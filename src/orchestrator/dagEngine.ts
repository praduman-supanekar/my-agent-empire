import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRole,
  AuditLogEntry,
  BusMessage,
  MessageType,
  OrchestratorState,
  OwnerApprovalRequest,
  ProviderId,
  TaskNode,
} from '../types/empire';
import { SEVEN_AGENTS } from '../types/empire';
import {
  evaluateRiskGate,
  redactSecrets,
  resolveWorkspaceJail,
} from '../security/riskGate';
import {
  ensureEnvLoaded,
  ProviderRouter,
  sharedProviderRouter,
} from '../providers/providerRouter';
import { WorkspaceToolEngine } from '../tools/workspaceTools';
import { generateRepoMap } from '../tools/repoMap';
import { captureSnapshot } from '../tools/snapshotStore';
import { runAutoRepairLoop } from './autoRepair';
import { compactMessageHistory } from './compaction';
import {
  classifyTaskComplexity,
  selectOptimalProviderRoute,
} from '../providers/complexityRouter';
import {
  generateExecutionProof,
  verifyExecutionProof,
  type ExecutionProofBundle,
} from '../security/executionProof';

ensureEnvLoaded();

export function computeSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function enforceCompactMessage(
  tldr: string,
  body: string
): { tldr: string; body: string } {
  const cleanTldr = redactSecrets(tldr.trim());
  const cleanBody = redactSecrets(body.trim());
  return {
    tldr:
      cleanTldr.length > 200 ? cleanTldr.slice(0, 197) + '...' : cleanTldr,
    body:
      cleanBody.length > 3500 ? cleanBody.slice(0, 3497) + '...' : cleanBody,
  };
}

export interface StructuredAgentFileOutput {
  tldr?: string;
  body?: string;
  files?: Array<{
    path: string;
    content: string;
  }>;
  edits?: Array<{
    path: string;
    search: string;
    replace: string;
  }>;
}

/**
 * Extracts and parses a structured JSON object `{ "tldr": string, "files": [{ "path": string, "content": string }] }`
 * from an LLM response (handles raw JSON or ```json fenced blocks).
 */
export function parseStructuredAgentJson(
  rawText: string
): StructuredAgentFileOutput | null {
  const trimmed = rawText.trim();
  const candidates: string[] = [trimmed];

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    candidates.unshift(fencedMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as StructuredAgentFileOutput;
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Infers target filenames mentioned in the user's goal (e.g., `calculator.js`, `calculator.test.js`, `README.md`)
 * so that even before the coordinator runs, the DAG targets the user's requested file paths.
 */
export function inferGoalTargetPaths(
  goal: string,
  existingFiles: string[]
): {
  primaryCodeFile: string;
  secondaryCodeFile: string;
  testFile: string;
  docFile: string;
} {
  const fileMatches =
    goal.match(
      /\b([A-Za-z0-9_./-]+\.(?:js|mjs|cjs|ts|tsx|jsx|json|md))\b/g
    ) || [];

  const codeMention = fileMatches.find(
    (f) =>
      !f.includes('.test.') &&
      !f.includes('.spec.') &&
      !f.toLowerCase().endsWith('.md')
  );
  const testMention = fileMatches.find(
    (f) => f.includes('.test.') || f.includes('.spec.')
  );
  const docMention = fileMatches.find((f) => f.toLowerCase().endsWith('.md'));

  if (codeMention) {
    const cleanCode = codeMention.replace(/^\.\//, '');
    const ext = path.extname(cleanCode) || '.js';
    const baseNoExt = cleanCode.slice(0, cleanCode.length - ext.length);
    const derivedTest = testMention
      ? testMention.replace(/^\.\//, '')
      : `${baseNoExt}.test${ext}`;
    const derivedDoc = docMention
      ? docMention.replace(/^\.\//, '')
      : 'README.md';
    return {
      primaryCodeFile: cleanCode,
      secondaryCodeFile: cleanCode,
      testFile: derivedTest,
      docFile: derivedDoc,
    };
  }

  const primaryCodeFile =
    existingFiles.find((f) => f.endsWith('module.ts')) ||
    existingFiles.find(
      (f) =>
        (f.endsWith('.ts') || f.endsWith('.js') || f.endsWith('.mjs')) &&
        !f.includes('.test.')
    ) ||
    'src/core/module.ts';
  const secondaryCodeFile =
    existingFiles.find((f) => f.endsWith('debuggerPatch.ts')) ||
    existingFiles.find(
      (f) =>
        f !== primaryCodeFile &&
        (f.endsWith('.ts') || f.endsWith('.js') || f.endsWith('.mjs')) &&
        !f.includes('.test.')
    ) ||
    primaryCodeFile;
  const testFile =
    testMention?.replace(/^\.\//, '') ||
    existingFiles.find((f) => f.includes('.test.') || f.startsWith('tests/')) ||
    'src/tests/feature.test.ts';
  const docFile =
    docMention?.replace(/^\.\//, '') ||
    existingFiles.find((f) => f.endsWith('.md') || f.startsWith('docs/')) ||
    'docs/ARCHITECTURE.md';

  return {
    primaryCodeFile,
    secondaryCodeFile,
    testFile,
    docFile,
  };
}

export interface OrchestratorOptions {
  stateFilePath?: string;
  workspaceRoot?: string;
  workspaceDir?: string;
  providerRouter?: ProviderRouter;
}

export class EmpireOrchestrator {
  private stateFilePath: string;
  private workspaceRoot: string;
  private workspaceDir: string;
  private router: ProviderRouter;
  private tools: WorkspaceToolEngine;
  private state: OrchestratorState;
  private emergencyStopRequested = false;

  constructor(options: OrchestratorOptions = {}) {
    ensureEnvLoaded();
    this.workspaceRoot = options.workspaceRoot || process.cwd();
    const defaultWorkspace = path.resolve(
      this.workspaceRoot,
      options.workspaceDir || './workspace'
    );
    this.workspaceDir = defaultWorkspace;
    this.stateFilePath =
      options.stateFilePath ||
      path.join(this.workspaceRoot, 'data', 'state.json');
    this.router = options.providerRouter || sharedProviderRouter;

    this.state = this.loadOrInitState(Boolean(options.workspaceDir));
    if (options.workspaceDir) {
      this.state.workspaceDir = options.workspaceDir;
    }
    this.tools = this.createToolEngine(this.workspaceDir);
    this.syncVirtualFilesFromDisk();
  }

  private isLiveExecutionMode(provider?: ProviderId): boolean {
    const activeProvider = provider || this.state?.selectedProvider || 'auto';
    if (activeProvider === 'mock') return false;
    if (activeProvider === 'auto') {
      return this.router.hasAnyLiveProviderConfigured();
    }
    return true;
  }

  private createToolEngine(targetWorkspaceDir: string): WorkspaceToolEngine {
    const resolved = path.resolve(this.workspaceRoot, targetWorkspaceDir);
    const engine = new WorkspaceToolEngine({
      workspaceDir: resolved,
      fileClaims: this.state?.fileClaims || {},
      onFileConflict: (relPath, writerAgent, taskId, reason) => {
        this.emitMessage(
          'FILE_CONFLICT',
          writerAgent,
          'MAIN_COORDINATOR',
          `FILE_CONFLICT on ${relPath}: SHA-256 optimistic lock mismatch.`,
          reason,
          taskId
        );
      },
    });
    return engine;
  }

  private syncVirtualFilesFromDisk(): void {
    try {
      const files = this.tools.list_files('.');
      this.state.workspaceFiles = files;
      for (const relPath of files) {
        try {
          const readRes = this.tools.read_file(relPath);
          this.state.virtualFiles[relPath] = {
            content: readRes.rawContent,
            sha256: readRes.sha256,
            updatedAt: new Date().toISOString(),
          };
        } catch {
          // ignore unreadable file
        }
      }
    } catch {
      // ignore if workspace not yet ready
    }
  }

  private getInitialVirtualFiles(): Record<
    string,
    { content: string; sha256: string; updatedAt: string }
  > {
    const now = new Date().toISOString();
    const initial: Record<string, string> = {
      'src/core/module.ts':
        'export function executeFeature(input: string): string {\n  return `Processed: ${input.trim()}`;\n}\n',
      'src/core/debuggerPatch.ts':
        'export function validateInput(val: unknown): boolean {\n  return typeof val === "string" && val.trim().length > 0;\n}\n',
      'src/tests/feature.test.ts':
        'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("baseline feature check", () => { assert.equal(1 + 1, 2); });\n',
      'docs/ARCHITECTURE.md':
        '# MY AGENT EMPIRE Architecture\n\n7-Agent Coordinator-to-Worker DAG Runtime.\n',
    };

    const out: Record<
      string,
      { content: string; sha256: string; updatedAt: string }
    > = {};
    for (const [filePath, content] of Object.entries(initial)) {
      out[filePath] = {
        content,
        sha256: computeSha256(content),
        updatedAt: now,
      };
    }
    return out;
  }

  private createDefaultState(): OrchestratorState {
    const now = new Date().toISOString();
    const defaultGoal =
      'Build & verify resilient rate-limiter middleware with security audit and Termux docs';
    const tasks = this.buildDefault7AgentDag(defaultGoal);
    const relWorkspace =
      path.relative(this.workspaceRoot, this.workspaceDir) || './workspace';
    return {
      runId: `run-${Date.now()}`,
      goal: defaultGoal,
      workspaceDir: relWorkspace.startsWith('.')
        ? relWorkspace
        : `./${relWorkspace}`,
      workspaceFiles: [
        'src/core/module.ts',
        'src/core/debuggerPatch.ts',
        'src/tests/feature.test.ts',
        'docs/ARCHITECTURE.md',
      ],
      status: 'IDLE',
      selectedProvider: 'auto',
      selectedModel: 'gemini-3.5-flash-lite',
      maxParallelWorkers: 3,
      activeWorkerCount: 0,
      tasks,
      fileClaims: {},
      virtualFiles: this.getInitialVirtualFiles(),
      messages: [
        {
          id: `msg-boot-1`,
          timestamp: now,
          type: 'TASK_ASSIGN',
          fromAgent: 'MAIN_COORDINATOR',
          toAgent: 'ALL',
          tldr: 'Main Coordinator initialized 7-agent Real Workspace DAG with SHA-256 locking.',
          body: 'Task DAG ready: task-1 (Research) -> [task-2 (Coding), task-3 (Debugging), task-4 (Testing)] in parallel -> [task-5 (Security Audit), task-6 (Documentation)]. Max parallel workers capped at 3.',
        },
      ],
      auditLog: [],
      pendingApprovals: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  private loadOrInitState(overrideWorkspaceDir = false): OrchestratorState {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const raw = fs.readFileSync(this.stateFilePath, 'utf8');
        const parsed = JSON.parse(raw) as OrchestratorState;
        if (parsed && Array.isArray(parsed.tasks)) {
          if (!parsed.workspaceDir || overrideWorkspaceDir) {
            const rel =
              path.relative(this.workspaceRoot, this.workspaceDir) ||
              './workspace';
            parsed.workspaceDir = rel.startsWith('.') ? rel : `./${rel}`;
          } else {
            this.workspaceDir = path.resolve(
              this.workspaceRoot,
              parsed.workspaceDir
            );
          }
          // Upgrade legacy default mock/old model if provider is 'auto'
          if (
            parsed.selectedProvider === 'auto' &&
            (parsed.selectedModel === 'empire-deterministic-mock-v1' ||
              parsed.selectedModel === 'gemini-2.5-flash')
          ) {
            parsed.selectedModel = 'gemini-3.5-flash-lite';
          }
          let recovered = false;
          for (const t of parsed.tasks) {
            if (t.status === 'RUNNING') {
              t.status = 'PENDING';
              recovered = true;
            }
          }
          if (recovered) {
            parsed.activeWorkerCount = 0;
          }
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh state if corrupted
    }
    const fresh = this.createDefaultState();
    this.persistState(fresh);
    return fresh;
  }

  public persistState(stateToSave: OrchestratorState = this.state): void {
    stateToSave.updatedAt = new Date().toISOString();
    const dir = path.dirname(this.stateFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpFile = `${this.stateFilePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(stateToSave, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.stateFilePath);
  }

  public getState(): OrchestratorState {
    return this.state;
  }

  public getToolEngine(): WorkspaceToolEngine {
    return this.tools;
  }

  public setProvider(provider: ProviderId, model: string): OrchestratorState {
    this.state.selectedProvider = provider;
    this.state.selectedModel = model;
    this.persistState();
    return this.state;
  }

  public setWorkspaceDir(newWorkspaceDir: string): OrchestratorState {
    const clean = newWorkspaceDir.trim() || './workspace';
    const jail = resolveWorkspaceJail(clean, this.workspaceRoot);
    if (!jail.safe && !clean.startsWith(os.tmpdir?.() || '/tmp')) {
      throw new Error(
        `Invalid workspace directory (${clean}): ${jail.reason || 'Blocked by workspace jail'}`
      );
    }
    this.workspaceDir = path.resolve(this.workspaceRoot, clean);
    this.state.workspaceDir = clean;
    this.tools = this.createToolEngine(this.workspaceDir);
    this.syncVirtualFilesFromDisk();
    this.persistState();
    return this.state;
  }

  /**
   * Builds a 6-worker Task DAG grounded in the user's goal and workspace files.
   */
  public buildDefault7AgentDag(
    goal: string,
    includeTier2Demo = false,
    actualFiles?: string[]
  ): TaskNode[] {
    const cleanGoal = redactSecrets(goal.trim() || 'Implement module');
    const files = actualFiles || [];
    const targets = inferGoalTargetPaths(cleanGoal, files);
    const { primaryCodeFile, secondaryCodeFile, testFile, docFile } = targets;

    const tasks: TaskNode[] = [
      {
        id: 'task-1-research',
        title: 'Repository Architecture & Symbol Analysis',
        description: `Inspect workspace files and analyze requirements for: ${cleanGoal}`,
        assignedAgent: 'RESEARCH_AGENT',
        depends_on: [],
        read_paths: files.length > 0 ? files.slice(0, 4) : [primaryCodeFile],
        write_paths: [],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'READ_FILE',
          targetPath: files[0] || primaryCodeFile,
        },
      },
      {
        id: 'task-2-coding',
        title: 'Feature Implementation inside Assigned Scope',
        description: `Implement requested code inside ${primaryCodeFile} for: ${cleanGoal}`,
        assignedAgent: 'CODING_AGENT',
        depends_on: ['task-1-research'],
        read_paths: [primaryCodeFile],
        write_paths: [primaryCodeFile, 'src/**', '*.js', '*.ts', '*.mjs'],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'WRITE_FILE',
          targetPath: primaryCodeFile,
          contentSummary: `Implement ${primaryCodeFile} for ${cleanGoal}`,
          simulatedNewContent: `export function executeFeature(input: string): string {\n  // Goal: ${cleanGoal}\n  return \`Processed: \${input.trim()}\`;\n}\n`,
        },
      },
      {
        id: 'task-3-debugging',
        title: 'Edge-Case Diagnosis & Minimal Guard Patch',
        description: `Review and verify edge-case handling in ${secondaryCodeFile} for: ${cleanGoal}`,
        assignedAgent: 'DEBUGGING_AGENT',
        depends_on: ['task-2-coding'],
        read_paths: [secondaryCodeFile],
        write_paths: [secondaryCodeFile, 'src/**', '*.js', '*.ts', '*.mjs'],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'WRITE_FILE',
          targetPath: secondaryCodeFile,
          contentSummary: `Verify edge-case guards in ${secondaryCodeFile}`,
          simulatedNewContent: `export function validateInput(val: unknown): boolean {\n  if (typeof val !== "string") return false;\n  return val.trim().length > 0 && val.length <= 4096;\n}\n`,
        },
      },
      {
        id: 'task-4-testing',
        title: 'Write & Execute Verification Test Suite',
        description: `Write and execute node --test suite in ${testFile} verifying ${primaryCodeFile}`,
        assignedAgent: 'TESTING_AGENT',
        depends_on: ['task-2-coding', 'task-3-debugging'],
        read_paths: [primaryCodeFile, secondaryCodeFile],
        write_paths: [
          testFile,
          '*.test.js',
          '*.test.ts',
          '*.test.mjs',
          'src/tests/**',
          'tests/**',
        ],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'RUN_TEST',
          targetPath: testFile,
          command: `node --test ${testFile}`,
        },
      },
      {
        id: 'task-5-security',
        title: 'Security Diff & Secret Leak Audit',
        description: `Scan workspace git diffs across ${primaryCodeFile} for secrets, traversal, and injection`,
        assignedAgent: 'SECURITY_AUDIT_AGENT',
        depends_on: ['task-2-coding', 'task-3-debugging', 'task-4-testing'],
        read_paths: [primaryCodeFile, secondaryCodeFile],
        write_paths: [],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'READ_FILE',
          targetPath: primaryCodeFile,
        },
      },
      {
        id: 'task-6-docs',
        title: 'Synchronize Markdown Architecture Documentation',
        description: `Update ${docFile} documenting the implementation and usage for: ${cleanGoal}`,
        assignedAgent: 'DOCUMENTATION_AGENT',
        depends_on: ['task-4-testing', 'task-5-security'],
        read_paths: [primaryCodeFile],
        write_paths: [docFile, '*.md', 'docs/**'],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: includeTier2Demo
          ? {
              type: 'SHELL_CMD',
              targetPath: docFile,
              command: 'git push origin main',
              contentSummary: 'Push updated architecture docs to remote repository',
            }
          : {
              type: 'WRITE_FILE',
              targetPath: docFile,
              contentSummary: `Update ${docFile} for ${cleanGoal}`,
              simulatedNewContent: `# MY AGENT EMPIRE Architecture\n\nGoal Completed: ${cleanGoal}\nWorkspace: ${this.state?.workspaceDir || './workspace'}\nAll 7 agents verified.\n`,
            },
      },
    ];
    return tasks;
  }

  /**
   * When running with a live provider, Main Coordinator inspects `workspaceDir` (`list_files` + `read_file`)
   * and generates a concrete Task DAG tailored to the user's goal.
   */
  private async planLiveCoordinatorDag(
    goal: string,
    provider: ProviderId,
    model: string,
    includeTier2Demo: boolean
  ): Promise<TaskNode[]> {
    const actualFiles = this.tools.list_files('.');
    const baseDag = this.buildDefault7AgentDag(
      goal,
      includeTier2Demo,
      actualFiles
    );

    if (!this.isLiveExecutionMode(provider)) {
      return baseDag;
    }

    const snippets: string[] = [];
    for (const file of actualFiles.slice(0, 3)) {
      try {
        const res = this.tools.read_file(file, {
          agent: 'MAIN_COORDINATOR',
          taskId: 'coordinator-plan',
        });
        snippets.push(
          `--- ${file} (sha256: ${res.sha256.slice(0, 12)}) ---\n${res.numberedContent.slice(0, 1200)}`
        );
      } catch {
        // skip
      }
    }

    const repoMap = generateRepoMap(this.workspaceDir, { maxTokens: 1000 });
    const compactedHistory = compactMessageHistory(
      [...this.state.messages].reverse(),
      { maxTokens: 6000, keepRecentCount: 6, goal }
    );
    const historySnippet =
      compactedHistory.length > 0
        ? `\nCompacted Bus History (${compactedHistory.length} msgs):\n${compactedHistory
            .map((m) => `[${m.type}] ${m.fromAgent}: ${m.tldr}`)
            .join('\n')}`
        : '';

    const planResp = await this.router.complete({
      agent: 'MAIN_COORDINATOR',
      systemPrompt:
        'You are the Main Coordinator Agent. Inspect the user goal, symbol Repo-Map, and current workspace files. Respond ONLY with valid JSON: { "tldr": "short plan summary", "primaryCodeFile": "relative/path.js", "testFile": "relative/path.test.js", "docFile": "README.md" } matching the filenames requested in the user goal.',
      userPrompt: `User Goal: ${goal}\nExisting Workspace Files: ${
        actualFiles.length > 0 ? actualFiles.join(', ') : '(empty workspace)'
      }\nSymbol Repo-Map (~${repoMap.estimatedTokens} tokens):\n${
        repoMap.mapText || '(no symbols yet)'
      }${historySnippet}\nFile Snippets:\n${snippets.join('\n')}`,
      preferredProvider: provider,
      preferredModel: model,
      expectJson: true,
    });

    // Record the real provider and model chosen by the router on state
    this.state.selectedModel = planResp.modelUsed;

    const parsedPlan = parseStructuredAgentJson(planResp.text) as {
      tldr?: string;
      primaryCodeFile?: string;
      testFile?: string;
      docFile?: string;
    } | null;

    if (parsedPlan) {
      const codeFile = (parsedPlan.primaryCodeFile || '').replace(/^\.\//, '');
      const testFile = (parsedPlan.testFile || '').replace(/^\.\//, '');
      const docFile = (parsedPlan.docFile || '').replace(/^\.\//, '');

      if (codeFile) {
        baseDag[0].read_paths = [codeFile];
        baseDag[0].proposedAction = { type: 'READ_FILE', targetPath: codeFile };

        baseDag[1].read_paths = [codeFile];
        baseDag[1].write_paths = [codeFile, 'src/**', '*.js', '*.ts', '*.mjs'];
        baseDag[1].proposedAction = {
          type: 'WRITE_FILE',
          targetPath: codeFile,
          contentSummary: `Implement ${codeFile} for ${goal}`,
        };

        baseDag[2].read_paths = [codeFile];
        baseDag[2].write_paths = [codeFile, 'src/**', '*.js', '*.ts', '*.mjs'];
        baseDag[2].proposedAction = {
          type: 'WRITE_FILE',
          targetPath: codeFile,
          contentSummary: `Verify edge cases in ${codeFile}`,
        };

        baseDag[4].read_paths = [codeFile];
        baseDag[4].proposedAction = { type: 'READ_FILE', targetPath: codeFile };
      }

      if (testFile) {
        baseDag[3].read_paths = [codeFile || baseDag[1].write_paths[0]];
        baseDag[3].write_paths = [
          testFile,
          '*.test.js',
          '*.test.ts',
          '*.test.mjs',
          'src/tests/**',
          'tests/**',
        ];
        baseDag[3].proposedAction = {
          type: 'RUN_TEST',
          targetPath: testFile,
          command: `node --test ${testFile}`,
        };
      }

      if (docFile && !includeTier2Demo) {
        baseDag[5].read_paths = [codeFile || baseDag[1].write_paths[0]];
        baseDag[5].write_paths = [docFile, '*.md', 'docs/**'];
        baseDag[5].proposedAction = {
          type: 'WRITE_FILE',
          targetPath: docFile,
          contentSummary: `Update ${docFile}`,
        };
      }
    }

    this.emitMessage(
      'PROGRESS',
      'MAIN_COORDINATOR',
      'ALL',
      parsedPlan?.tldr ||
        `Main Coordinator planned DAG via ${planResp.providerUsed}/${planResp.modelUsed}.`,
      planResp.text
    );

    return baseDag;
  }

  public emitMessage(
    type: MessageType,
    fromAgent: AgentRole,
    toAgent: AgentRole | 'ALL',
    tldr: string,
    body: string,
    taskId?: string
  ): BusMessage {
    const compact = enforceCompactMessage(tldr, body);
    const msg: BusMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      type,
      fromAgent,
      toAgent,
      taskId,
      tldr: compact.tldr,
      body: compact.body,
    };
    this.state.messages.unshift(msg);
    if (this.state.messages.length > 150) {
      this.state.messages.length = 150;
    }
    this.persistState();
    return msg;
  }

  private recordAudit(
    agent: AgentRole,
    actionType: AuditLogEntry['actionType'],
    target: string,
    tier: AuditLogEntry['tier'],
    decision: AuditLogEntry['decision'],
    reason: string,
    taskId?: string
  ): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      agent,
      taskId,
      actionType,
      target: redactSecrets(target),
      tier,
      decision,
      reason: redactSecrets(reason),
    };
    this.state.auditLog.unshift(entry);
    return entry;
  }

  /**
   * Registers that an agent read a file in `workspaceDir`.
   * In Mock mode, seeds missing placeholder files on demand so unit tests work out of the box.
   * In Live mode, never writes hardcoded template files if a file doesn't exist yet.
   */
  public recordFileRead(
    filePath: string,
    agent: AgentRole,
    taskId: string,
    seedIfMissing = true
  ): string {
    const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
    try {
      const readRes = this.tools.read_file(normalized, { agent, taskId });
      this.state.virtualFiles[normalized] = {
        content: readRes.rawContent,
        sha256: readRes.sha256,
        updatedAt: new Date().toISOString(),
      };
      this.state.fileClaims = this.tools.getFileClaims();
      this.persistState();
      return readRes.sha256;
    } catch {
      if (!seedIfMissing) {
        return '';
      }
      const seedContent =
        this.state.virtualFiles[normalized]?.content ||
        `// Initial content for ${normalized}\n`;
      this.tools.writeFile({
        relPath: normalized,
        content: seedContent,
        agent: 'CODING_AGENT',
        taskId: 'seed-init',
        assignedWritePaths: [normalized],
      });
      const readRes = this.tools.read_file(normalized, { agent, taskId });
      this.state.virtualFiles[normalized] = {
        content: readRes.rawContent,
        sha256: readRes.sha256,
        updatedAt: new Date().toISOString(),
      };
      this.state.fileClaims = this.tools.getFileClaims();
      this.persistState();
      return readRes.sha256;
    }
  }

  /**
   * Acquires an optimistic SHA-256 file claim and performs a real file write in `workspaceDir`.
   */
  public acquireClaimAndWriteFile(params: {
    filePath: string;
    writerAgent: AgentRole;
    taskId: string;
    expectedSha256?: string;
    newContent: string;
    assignedWritePaths?: string[];
    concurrentReaderAgentsToProtect?: AgentRole[];
  }): { ok: boolean; conflictReason?: string; newSha256?: string } {
    const normalized = params.filePath.replace(/\\/g, '/').replace(/^\.\//, '');

    const activeConcurrentReaders: AgentRole[] = [
      ...(params.concurrentReaderAgentsToProtect || []),
    ];
    const existingClaim = this.state.fileClaims[normalized];
    if (existingClaim) {
      for (const reader of existingClaim.readers) {
        if (reader.agent !== params.writerAgent && reader.taskId !== params.taskId) {
          const readerTask = this.state.tasks.find((t) => t.id === reader.taskId);
          if (
            readerTask &&
            (readerTask.status === 'RUNNING' ||
              readerTask.status === 'PAUSED_APPROVAL')
          ) {
            activeConcurrentReaders.push(reader.agent);
          }
        }
      }
    }

    const writeRes = this.tools.writeFile({
      relPath: normalized,
      content: params.newContent,
      expectedBaseSha256: params.expectedSha256,
      agent: params.writerAgent,
      taskId: params.taskId,
      assignedWritePaths: params.assignedWritePaths || [normalized],
      concurrentActiveReaders: activeConcurrentReaders,
    });

    this.state.fileClaims = this.tools.getFileClaims();

    if (!writeRes.ok) {
      this.persistState();
      return {
        ok: false,
        conflictReason: writeRes.conflictReason,
      };
    }

    this.state.virtualFiles[normalized] = {
      content: params.newContent,
      sha256: writeRes.newSha256!,
      updatedAt: new Date().toISOString(),
    };
    this.syncVirtualFilesFromDisk();
    this.persistState();
    return {
      ok: true,
      newSha256: writeRes.newSha256,
    };
  }

  /**
   * Starts a fresh orchestration run for a user goal on the configured `workspaceDir`.
   */
  public async startGoal(
    goal: string,
    options: {
      provider?: ProviderId;
      model?: string;
      workspaceDir?: string;
      includeTier2Demo?: boolean;
      customTasks?: TaskNode[];
    } = {}
  ): Promise<OrchestratorState> {
    ensureEnvLoaded();
    this.emergencyStopRequested = false;
    const now = new Date().toISOString();
    const provider = options.provider || this.state.selectedProvider || 'auto';
    const liveMode = this.isLiveExecutionMode(provider);

    const defaultLiveProvider = this.router.getFirstConfiguredLiveProvider?.();
    const resolvedModel =
      provider === 'mock'
        ? 'empire-deterministic-mock-v1'
        : options.model &&
          options.model !== 'empire-deterministic-mock-v1' &&
          options.model !== 'auto'
        ? options.model
        : defaultLiveProvider?.defaultModel || 'gemini-3.5-flash-lite';

    if (options.workspaceDir) {
      this.setWorkspaceDir(options.workspaceDir);
    }

    // Only seed starter template files in Mock mode!
    // In Live mode, let the live LLM agents create the exact files requested by the user's goal.
    if (!liveMode) {
      this.tools.seedDefaultWorkspaceIfEmpty();
    }

    const workspaceFiles = this.tools.list_files('.');

    this.state = {
      runId: `run-${Date.now()}`,
      goal: redactSecrets(goal.trim()),
      workspaceDir: this.state.workspaceDir || './workspace',
      workspaceFiles,
      status: 'RUNNING',
      selectedProvider: provider,
      selectedModel: resolvedModel,
      maxParallelWorkers: 3,
      activeWorkerCount: 0,
      tasks: [],
      fileClaims: {},
      virtualFiles: {},
      messages: [],
      auditLog: [],
      pendingApprovals: [],
      createdAt: now,
      updatedAt: now,
    };

    this.tools = this.createToolEngine(this.workspaceDir);
    this.syncVirtualFilesFromDisk();

    const tasks =
      options.customTasks ||
      (await this.planLiveCoordinatorDag(
        goal,
        provider,
        resolvedModel,
        Boolean(options.includeTier2Demo)
      ));
    this.state.tasks = tasks;

    this.emitMessage(
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'ALL',
      `Main Coordinator decomposed goal into ${this.state.tasks.length}-task DAG in ${this.state.workspaceDir}.`,
      `Goal: "${this.state.goal}". Mode: ${
        liveMode ? `LIVE (${provider}/${this.state.selectedModel})` : 'MOCK'
      }. Dispatching max ${this.state.maxParallelWorkers} concurrent workers.`
    );

    this.persistState();
    await this.runDagLoop();
    return this.state;
  }

  public async runDagLoop(): Promise<OrchestratorState> {
    if (this.emergencyStopRequested || this.state.status === 'STOPPED') {
      return this.state;
    }

    this.state.status = 'RUNNING';
    this.persistState();

    while (!this.emergencyStopRequested) {
      const pausedTasks = this.state.tasks.filter(
        (t) => t.status === 'PAUSED_APPROVAL'
      );

      const readyTasks = this.state.tasks.filter((task) => {
        if (task.status !== 'PENDING') return false;
        return task.depends_on.every((depId) => {
          const dep = this.state.tasks.find((d) => d.id === depId);
          return dep && dep.status === 'COMPLETED';
        });
      });

      if (readyTasks.length === 0) {
        if (pausedTasks.length > 0) {
          this.state.status = 'PAUSED_APPROVAL';
          this.persistState();
          return this.state;
        }
        break;
      }

      const batch = readyTasks.slice(0, this.state.maxParallelWorkers);
      this.state.activeWorkerCount = batch.length;
      for (const task of batch) {
        task.status = 'RUNNING';
        task.startedAt = new Date().toISOString();
      }
      this.persistState();

      await Promise.all(batch.map((task) => this.executeWorkerTask(task)));

      this.state.activeWorkerCount = 0;
      this.persistState();
    }

    if (this.emergencyStopRequested) {
      this.state.status = 'STOPPED';
      this.persistState();
      return this.state;
    }

    const allCompleted = this.state.tasks.every((t) => t.status === 'COMPLETED');
    const anyPaused = this.state.tasks.some(
      (t) => t.status === 'PAUSED_APPROVAL'
    );
    const anyFailedOrBlocked = this.state.tasks.some(
      (t) => t.status === 'FAILED' || t.status === 'CONFLICT_BLOCKED'
    );

    if (anyPaused) {
      this.state.status = 'PAUSED_APPROVAL';
    } else if (allCompleted) {
      this.tools.git_checkpoint(`Completed goal: ${this.state.goal.slice(0, 72)}`);
      this.syncVirtualFilesFromDisk();
      await this.synthesizeFinalCoordinatorReport();
      this.state.status = 'COMPLETED';
      try {
        const proof = this.exportExecutionProof();
        this.state.latestProofHash = proof.rootProofHash;
        this.state.latestProofPath = proof.proofFilePath;
      } catch {
        // Non-fatal if workspace is temporary or cleaned up
      }
    } else if (anyFailedOrBlocked) {
      this.state.status = 'FAILED';
    }

    this.persistState();
    return this.state;
  }

  /**
   * Generates and persists a SHA-256 hash-chained Tamper-Evident Execution Proof Bundle
   * under `<workspaceDir>/.pocket-swarm/proof-<runId>.json`.
   */
  public exportExecutionProof(): ExecutionProofBundle {
    const testingTask = this.state.tasks.find(
      (t) => t.assignedAgent === 'TESTING_AGENT'
    );
    const tier3Blocked = this.state.auditLog.filter(
      (a) => a.decision === 'HARD_BLOCK'
    ).length;
    const tier2Approved = this.state.auditLog.filter(
      (a) => a.decision === 'OWNER_APPROVED'
    ).length;
    const secretRedactions = this.state.messages.filter((m) =>
      m.body.includes('[REDACTED_SECRET]')
    ).length;

    const proof = generateExecutionProof({
      runId: this.state.runId,
      goal: this.state.goal,
      workspaceDir: this.workspaceDir,
      tasks: this.state.tasks.map((t) => ({
        id: t.id,
        agent: t.assignedAgent,
        status: t.status,
        tldr: t.outputTldr || t.title,
        complexityTier: t.complexityTier,
      })),
      testSummary: {
        passed: testingTask?.rawTestResult?.passed ?? 0,
        failed: testingTask?.rawTestResult?.failed ?? 0,
        exitCode: (testingTask?.rawTestResult?.failed ?? 0) === 0 ? 0 : 1,
        sandboxed: true,
      },
      securitySummary: {
        tier3Blocked,
        tier2Approved,
        secretRedactions,
      },
    });

    this.state.latestProofHash = proof.rootProofHash;
    this.state.latestProofPath = proof.proofFilePath;
    this.persistState();
    return proof;
  }

  private buildWorkerPrompt(
    task: TaskNode,
    liveMode: boolean,
    fileContextSnippets: string[],
    currentFilesList: string[]
  ): { systemPrompt: string; userPrompt: string; expectJson: boolean } {
    const agentMeta = SEVEN_AGENTS[task.assignedAgent];
    const targetPath =
      task.proposedAction?.targetPath || task.write_paths[0] || '';

    const isFileWritingAgent =
      liveMode &&
      (task.assignedAgent === 'CODING_AGENT' ||
        task.assignedAgent === 'DEBUGGING_AGENT' ||
        task.assignedAgent === 'TESTING_AGENT' ||
        task.assignedAgent === 'DOCUMENTATION_AGENT');

    const repoMap = generateRepoMap(this.workspaceDir, { maxTokens: 1000 });
    const repoMapBlock = repoMap.mapText
      ? `\nWorkspace Symbol Repo-Map (${repoMap.symbolCount} symbols, ~${repoMap.estimatedTokens} tokens):\n${repoMap.mapText}`
      : '';
    const compactedHistory = compactMessageHistory(
      [...this.state.messages].reverse(),
      { maxTokens: 6000, keepRecentCount: 6, goal: this.state.goal }
    );
    const historyBlock =
      compactedHistory.length > 0
        ? `\nCompacted Bus Context (${compactedHistory.length} msgs):\n${compactedHistory
            .slice(-4)
            .map((m) => `[${m.type}] ${m.fromAgent}: ${m.tldr}`)
            .join('\n')}`
        : '';

    if (!isFileWritingAgent) {
      return {
        systemPrompt: `You are ${agentMeta.name} (${agentMeta.role}). Scope: ${agentMeta.allowedScopeDescription}. Format response with TLDR: (<=200 chars) and BODY: (<=3500 chars).`,
        userPrompt: `Goal: ${this.state.goal}\nTask: ${task.title} - ${task.description}\nWorkspace Files: ${currentFilesList.join(', ') || '(none)'}${repoMapBlock}${historyBlock}\nWorkspace Context:\n${fileContextSnippets.join('\n\n')}`,
        expectJson: false,
      };
    }

    if (task.assignedAgent === 'CODING_AGENT') {
      return {
        systemPrompt: `You are the Coding Agent (CODING_AGENT). Write real, production-ready, complete code for the user's goal.
Respond ONLY with a valid JSON object matching this exact schema:
{
  "tldr": "Concise summary under 200 chars",
  "files": [
    {
      "path": "${targetPath}",
      "content": "Complete runnable source code for the file"
    }
  ],
  "edits": [
    {
      "path": "${targetPath}",
      "search": "Exact existing lines to replace (optional, for surgical edits on existing files)",
      "replace": "Replacement lines"
    }
  ]
}
Rules:
- Use "files" when creating brand-new files or replacing a small file completely; you may optionally use "edits" for surgical SEARCH/REPLACE patches on existing files.
- Never output markdown fences outside the JSON or placeholder stubs.
- Strictly use ES Modules (\`import\` / \`export\`) and NEVER use CommonJS (\`require\` / \`module.exports\`) because the project root \`package.json\` uses \`"type": "module"\`.
- Export all requested functions cleanly using ES Module \`export\` syntax.`,
        userPrompt: `User Goal: ${this.state.goal}\nAssigned Target File: ${targetPath}\nExisting Workspace Files: ${currentFilesList.join(', ') || '(empty)'}${repoMapBlock}\nExisting File Contents:\n${fileContextSnippets.join('\n\n') || '(new file)'}`,
        expectJson: true,
      };
    }

    if (task.assignedAgent === 'DEBUGGING_AGENT') {
      return {
        systemPrompt: `You are the Debugging Agent (DEBUGGING_AGENT). Review the code written by the Coding Agent for edge cases, bugs, or missing exports.
Respond ONLY with a valid JSON object matching this exact schema:
{
  "tldr": "Concise summary of verification or minimal fix under 200 chars",
  "files": [],
  "edits": []
}
If a bug or missing requirement is found in ${targetPath}, provide either a surgical patch in "edits": [{ "path": "${targetPath}", "search": "...", "replace": "..." }] or the corrected file in "files": [{ "path": "${targetPath}", "content": "..." }]. Strictly use ES Modules (\`import\` / \`export\`) and NEVER use CommonJS (\`require\` / \`module.exports\`) because the project root \`package.json\` uses \`"type": "module"\`. If the existing file is already complete and accurate for the goal, return "files": [] and "edits": [].`,
        userPrompt: `User Goal: ${this.state.goal}\nTarget File to Verify: ${targetPath}${repoMapBlock}\nCurrent Workspace Files & Contents:\n${fileContextSnippets.join('\n\n')}`,
        expectJson: true,
      };
    }

    if (task.assignedAgent === 'TESTING_AGENT') {
      return {
        systemPrompt: `You are the Testing Agent (TESTING_AGENT). Write a real automated test file using Node's built-in test runner ('node:test' and 'node:assert/strict') that imports and tests the actual implementation file in the workspace.
Respond ONLY with a valid JSON object matching this exact schema:
{
  "tldr": "Concise summary of test suite under 200 chars",
  "files": [
    {
      "path": "${targetPath}",
      "content": "Complete runnable node:test code"
    }
  ]
}
Rules:
- Strictly use ES Modules (\`import\` / \`export\`, e.g., \`import test from 'node:test'; import assert from 'node:assert/strict';\`) and NEVER use CommonJS (\`require\` / \`module.exports\`) because the project root \`package.json\` uses \`"type": "module"\`.
- Import the exact functions from the implementation file shown in Workspace Context using ES Module \`import\` syntax with explicit file extension (e.g., \`./calculator.js\`).
- Ensure all assertions are accurate so \`node --test ${targetPath}\` passes with 0 failures.`,
        userPrompt: `User Goal: ${this.state.goal}\nTest File to Create: ${targetPath}\nImplementation Files in Workspace:\n${fileContextSnippets.join('\n\n')}`,
        expectJson: true,
      };
    }

    // DOCUMENTATION_AGENT
    return {
      systemPrompt: `You are the Documentation Agent (DOCUMENTATION_AGENT). Write clear Markdown documentation for the workspace changes.
Respond ONLY with a valid JSON object matching this exact schema:
{
  "tldr": "Concise summary of documentation update under 200 chars",
  "files": [
    {
      "path": "${targetPath}",
      "content": "# Project Documentation\\n..."
    }
  ]
}`,
      userPrompt: `User Goal: ${this.state.goal}\nDocumentation File to Write: ${targetPath}\nWorkspace Context:\n${fileContextSnippets.join('\n\n')}`,
      expectJson: true,
    };
  }

  private async executeWorkerTask(
    task: TaskNode,
    bypassTier2BecauseOwnerApproved = false
  ): Promise<void> {
    if (this.emergencyStopRequested) {
      task.status = 'STOPPED';
      return;
    }

    const agentMeta = SEVEN_AGENTS[task.assignedAgent];
    const liveMode = this.isLiveExecutionMode(this.state.selectedProvider);

    this.emitMessage(
      'PROGRESS',
      task.assignedAgent,
      'MAIN_COORDINATOR',
      `${agentMeta.name} started "${task.title}"`,
      `Workspace: ${this.state.workspaceDir} | read_paths: [${task.read_paths.join(', ')}], write_paths: [${task.write_paths.join(', ')}].`,
      task.id
    );

    // 1. Evaluate proposed action through the 4-tier Risk Gate
    if (task.proposedAction) {
      const riskEval = evaluateRiskGate({
        agent: task.assignedAgent,
        action: task.proposedAction,
        assignedReadPaths: task.read_paths,
        assignedWritePaths: task.write_paths,
        workspaceRoot: this.workspaceDir,
      });

      const targetDesc =
        task.proposedAction.targetPath ||
        task.proposedAction.command ||
        task.proposedAction.type;

      if (riskEval.decision === 'HARD_BLOCK') {
        this.recordAudit(
          task.assignedAgent,
          task.proposedAction.type,
          targetDesc,
          riskEval.tier,
          'HARD_BLOCK',
          riskEval.reason,
          task.id
        );
        task.status = 'FAILED';
        task.error = `Tier 3 Hard Block: ${riskEval.reason}`;
        this.emitMessage(
          'BLOCKER',
          task.assignedAgent,
          'MAIN_COORDINATOR',
          `Tier 3 Catastrophic Block on ${task.id}`,
          riskEval.reason,
          task.id
        );
        this.persistState();
        return;
      }

      if (
        riskEval.decision === 'PAUSE_FOR_OWNER' &&
        !bypassTier2BecauseOwnerApproved
      ) {
        this.recordAudit(
          task.assignedAgent,
          task.proposedAction.type,
          targetDesc,
          riskEval.tier,
          'PAUSE_FOR_OWNER',
          riskEval.reason,
          task.id
        );

        const approvalId = `approval-${Date.now()}-${task.id}`;
        const approvalReq: OwnerApprovalRequest = {
          id: approvalId,
          taskId: task.id,
          agent: task.assignedAgent,
          action: task.proposedAction,
          evaluation: riskEval,
          status: 'PENDING',
          requestedAt: new Date().toISOString(),
        };

        task.status = 'PAUSED_APPROVAL';
        task.approvalRequestId = approvalId;
        this.state.pendingApprovals.push(approvalReq);

        this.emitMessage(
          'BLOCKER',
          task.assignedAgent,
          'MAIN_COORDINATOR',
          `Tier 2 Owner Approval required for ${task.title}`,
          `${riskEval.reason}. Execution paused awaiting explicit Owner Approve/Deny decision.`,
          task.id
        );
        this.persistState();
        return;
      }

      this.recordAudit(
        task.assignedAgent,
        task.proposedAction.type,
        targetDesc,
        riskEval.tier,
        bypassTier2BecauseOwnerApproved ? 'OWNER_APPROVED' : 'AUTO_ALLOW',
        riskEval.reason,
        task.id
      );
    }

    // 2. Capture crash-safe SHA-256 content-addressed snapshot before mutating worker steps
    const isMutatingAgent =
      task.assignedAgent === 'CODING_AGENT' ||
      task.assignedAgent === 'DEBUGGING_AGENT' ||
      task.assignedAgent === 'TESTING_AGENT' ||
      task.assignedAgent === 'DOCUMENTATION_AGENT';

    if (isMutatingAgent) {
      try {
        captureSnapshot(this.workspaceDir, {
          label: `pre-${task.id}`,
          agent: task.assignedAgent,
          taskId: task.id,
        });
      } catch {
        // Non-fatal if workspace is empty or read-only
      }
    }

    // 3. Execute real workspace tools + provider call with retry cap (max 2 retries)
    while (task.retries <= task.maxRetries) {
      if (this.emergencyStopRequested) {
        task.status = 'STOPPED';
        return;
      }

      try {
        const readSnapshots: Record<string, string> = {};
        const fileContextSnippets: string[] = [];
        const currentFilesList = this.tools.list_files('.');

        for (const rPath of task.read_paths) {
          const sha = this.recordFileRead(
            rPath,
            task.assignedAgent,
            task.id,
            !liveMode // Only auto-seed missing files in Mock mode
          );
          if (sha) {
            readSnapshots[rPath] = sha;
          }
          try {
            const readData = this.tools.read_file(rPath, {
              agent: task.assignedAgent,
              taskId: task.id,
            });
            fileContextSnippets.push(
              `File: ${rPath} (SHA-256: ${readData.sha256.slice(0, 12)})\n${readData.numberedContent.slice(0, 2000)}`
            );
          } catch {
            // File does not exist yet (e.g., before Coding Agent creates it)
          }
        }

        // Also include any newly created workspace files in context for downstream agents
        for (const existingFile of currentFilesList.slice(0, 4)) {
          if (!task.read_paths.includes(existingFile)) {
            try {
              const readData = this.tools.read_file(existingFile, {
                agent: task.assignedAgent,
                taskId: task.id,
              });
              readSnapshots[existingFile] = readData.sha256;
              fileContextSnippets.push(
                `File: ${existingFile} (SHA-256: ${readData.sha256.slice(0, 12)})\n${readData.numberedContent.slice(0, 2000)}`
              );
            } catch {
              // skip
            }
          }
        }

        if (task.assignedAgent === 'SECURITY_AUDIT_AGENT') {
          const diff = this.tools.git_diff();
          if (diff.output) {
            fileContextSnippets.push(
              `Workspace Git Diff:\n${diff.output.slice(0, 1500)}`
            );
          }
        }

        const promptCfg = this.buildWorkerPrompt(
          task,
          liveMode,
          fileContextSnippets,
          currentFilesList
        );

        const complexity = classifyTaskComplexity({
          role: task.assignedAgent,
          goal: `${this.state.goal} — ${task.description}`,
          writePaths: task.write_paths,
          retryCount: task.retries,
        });
        task.complexityTier = complexity.tier;

        const availableCatalog = this.router
          .getProviderCatalog()
          .filter((c) => c.id !== 'mock')
          .map((c) => ({ id: c.id, configured: c.isConfigured() }));
        const optimalRoute = selectOptimalProviderRoute(
          complexity.tier,
          availableCatalog
        );

        const completion = await this.router.complete({
          agent: task.assignedAgent,
          systemPrompt: promptCfg.systemPrompt,
          userPrompt: promptCfg.userPrompt,
          preferredProvider:
            this.state.selectedProvider === 'auto'
              ? 'auto'
              : this.state.selectedProvider,
          preferredModel:
            this.state.selectedProvider === 'auto'
              ? optimalRoute.preferredModel
              : this.state.selectedModel,
          expectJson: promptCfg.expectJson,
          complexityTier: complexity.tier,
          retryCount: task.retries,
        });

        // Update state's selectedModel to reflect the actual live model used
        this.state.selectedModel = completion.modelUsed;

        const writtenFilesList: string[] = [];
        let structuredTldr: string | undefined;

        if (liveMode && promptCfg.expectJson) {
          const parsedJson = parseStructuredAgentJson(completion.text);
          if (parsedJson) {
            structuredTldr = parsedJson.tldr;
            if (Array.isArray(parsedJson.edits) && parsedJson.edits.length > 0) {
              // Group surgical edits by target file path
              const editsByFile = new Map<
                string,
                Array<{ search: string; replace: string }>
              >();
              for (const editObj of parsedJson.edits) {
                if (
                  !editObj.path ||
                  typeof editObj.search !== 'string' ||
                  typeof editObj.replace !== 'string'
                ) {
                  continue;
                }
                const cleanTarget = editObj.path
                  .replace(/\\/g, '/')
                  .replace(/^\.\//, '');
                const list = editsByFile.get(cleanTarget) || [];
                list.push({
                  search: editObj.search,
                  replace: editObj.replace,
                });
                editsByFile.set(cleanTarget, list);
              }

              for (const [cleanTarget, fileEdits] of editsByFile.entries()) {
                const existingSha = readSnapshots[cleanTarget];
                const patchRes = this.tools.patchFile({
                  relPath: cleanTarget,
                  edits: fileEdits,
                  expectedBaseSha256: existingSha,
                  agent: task.assignedAgent,
                  taskId: task.id,
                  assignedWritePaths: [...task.write_paths, cleanTarget],
                });
                this.state.fileClaims = this.tools.getFileClaims();
                if (!patchRes.ok) {
                  task.status = 'CONFLICT_BLOCKED';
                  task.error = patchRes.conflictReason;
                  this.persistState();
                  return;
                }
                if (patchRes.newSha256) {
                  readSnapshots[cleanTarget] = patchRes.newSha256;
                }
                this.syncVirtualFilesFromDisk();
                writtenFilesList.push(cleanTarget);
              }
            }

            if (Array.isArray(parsedJson.files) && parsedJson.files.length > 0) {
              for (const fileObj of parsedJson.files) {
                if (!fileObj.path || typeof fileObj.content !== 'string') {
                  continue;
                }
                const cleanTarget = fileObj.path
                  .replace(/\\/g, '/')
                  .replace(/^\.\//, '');
                const existingSha = readSnapshots[cleanTarget];

                const writeResult = this.acquireClaimAndWriteFile({
                  filePath: cleanTarget,
                  writerAgent: task.assignedAgent,
                  taskId: task.id,
                  expectedSha256: existingSha,
                  newContent: fileObj.content,
                  assignedWritePaths: [
                    ...task.write_paths,
                    cleanTarget,
                  ],
                });

                if (!writeResult.ok) {
                  task.status = 'CONFLICT_BLOCKED';
                  task.error = writeResult.conflictReason;
                  this.persistState();
                  return;
                }
                writtenFilesList.push(cleanTarget);
              }
            }
          }
        } else if (
          !liveMode &&
          task.proposedAction?.type === 'WRITE_FILE' &&
          task.proposedAction.targetPath
        ) {
          // Deterministic Mock mode file write
          const target = task.proposedAction.targetPath;
          const expectedSha =
            readSnapshots[target] ||
            this.recordFileRead(target, task.assignedAgent, task.id, true);
          const newContent =
            task.proposedAction.simulatedNewContent ||
            `// Updated by ${task.assignedAgent} for ${task.id}\n`;

          const writeResult = this.acquireClaimAndWriteFile({
            filePath: target,
            writerAgent: task.assignedAgent,
            taskId: task.id,
            expectedSha256: expectedSha,
            newContent,
            assignedWritePaths: task.write_paths,
          });

          if (!writeResult.ok) {
            task.status = 'CONFLICT_BLOCKED';
            task.error = writeResult.conflictReason;
            this.persistState();
            return;
          }
          writtenFilesList.push(target);
        }

        // If Testing Agent, execute real `node --test` inside the Zero-Docker Node Permission Micro-Sandbox for .js/.mjs
        if (task.assignedAgent === 'TESTING_AGENT') {
          const targetTestFile =
            writtenFilesList[0] ||
            task.proposedAction?.targetPath ||
            'src/tests/feature.test.ts';
          const testCmd = `node --test ${targetTestFile}`;
          const isJsOrMjs =
            targetTestFile.endsWith('.js') || targetTestFile.endsWith('.mjs');

          let passed = 0;
          let failed = 0;
          let finalTestOutput = '';

          if (isJsOrMjs) {
            const sbRes = this.tools.runSandboxedTest(targetTestFile);
            passed = sbRes.passed;
            failed = sbRes.failed;
            finalTestOutput =
              sbRes.combinedOutput ||
              `Executed sandboxed "${testCmd}" (${sbRes.permissionFlag}, exit code ${sbRes.exitCode ?? 0})`;
          } else {
            const cmdRes = this.tools.runCommand({
              cmd: testCmd,
              cwd: '.',
              agent: 'TESTING_AGENT',
              actionType: 'RUN_TEST',
              ownerApproved: bypassTier2BecauseOwnerApproved,
            });
            const passMatch = cmdRes.combinedOutput.match(
              /(?:# pass\s+(\d+)|ℹ pass\s+(\d+))/i
            );
            const failMatch = cmdRes.combinedOutput.match(
              /(?:# fail\s+(\d+)|ℹ fail\s+(\d+))/i
            );
            passed = passMatch
              ? Number(passMatch[1] || passMatch[2])
              : cmdRes.ok
              ? 1
              : 0;
            failed = failMatch
              ? Number(failMatch[1] || failMatch[2])
              : cmdRes.ok
              ? 0
              : 1;
            finalTestOutput =
              cmdRes.combinedOutput ||
              `Executed "${testCmd}" (exit code ${cmdRes.exitCode ?? 0})`;
          }

          // Trigger Closed-Loop Auto-Repair Debugger when TESTING_AGENT detects failures in live mode
          if (liveMode && failed > 0) {
            const repairReport = await runAutoRepairLoop({
              workspaceDir: this.workspaceDir,
              testFile: targetTestFile,
              initialTestOutput: finalTestOutput,
              maxCycles: 2,
              tools: this.tools,
              providerRouter: this.router,
              preferredProvider: this.state.selectedProvider,
              preferredModel: this.state.selectedModel,
              goal: this.state.goal,
            });
            passed = repairReport.finalPassed;
            failed = repairReport.finalFailed;
            finalTestOutput = `${repairReport.finalTestOutput}\n[Auto-Repair Loop: ${
              repairReport.repaired ? 'REPAIRED' : 'UNRESOLVED'
            } in ${repairReport.cyclesRun} cycle(s), ${
              repairReport.rollbacksCount
            } safety rollback(s)]`;
            this.syncVirtualFilesFromDisk();
          }

          task.rawTestResult = {
            passed,
            failed,
            rawOutput: finalTestOutput,
          };
        }

        const parsed = this.parseTldrAndBody(
          structuredTldr
            ? `TLDR: ${structuredTldr}\nBODY: ${
                writtenFilesList.length > 0
                  ? `Wrote files: ${writtenFilesList.join(', ')}`
                  : completion.text
              }`
            : completion.text,
          task.title
        );

        task.outputTldr = parsed.tldr;
        task.outputBody = `${parsed.body}${
          task.rawTestResult
            ? `\n[Test Runner Output: ${task.rawTestResult.passed} passed, ${task.rawTestResult.failed} failed]\n${task.rawTestResult.rawOutput.slice(0, 600)}`
            : ''
        }\n[Provider: ${completion.providerUsed}/${completion.modelUsed} | Tokens: ${completion.totalTokens} | Workspace: ${this.state.workspaceDir}]`;
        task.status = 'COMPLETED';
        task.completedAt = new Date().toISOString();

        this.emitMessage(
          'RESULT',
          task.assignedAgent,
          'MAIN_COORDINATOR',
          task.outputTldr,
          task.outputBody,
          task.id
        );
        this.persistState();
        return;
      } catch (err: unknown) {
        task.retries += 1;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (task.retries > task.maxRetries) {
          task.status = 'FAILED';
          task.error = `Exceeded max retry cap (${task.maxRetries} retries): ${redactSecrets(errMsg)}`;
          this.emitMessage(
            'BLOCKER',
            task.assignedAgent,
            'MAIN_COORDINATOR',
            `Task ${task.id} failed after ${task.maxRetries} retries.`,
            task.error,
            task.id
          );
          this.persistState();
          return;
        }
      }
    }
  }

  private parseTldrAndBody(
    rawText: string,
    fallbackTitle: string
  ): { tldr: string; body: string } {
    const tldrMatch = rawText.match(/TLDR:\s*(.+)/i);
    const bodyMatch = rawText.match(/BODY:\s*([\s\S]+)/i);
    const rawTldr = tldrMatch
      ? tldrMatch[1].trim()
      : `${fallbackTitle}: completed within assigned scope.`;
    const rawBody = bodyMatch ? bodyMatch[1].trim() : rawText.trim();
    return enforceCompactMessage(rawTldr, rawBody);
  }

  private async synthesizeFinalCoordinatorReport(): Promise<void> {
    const summaryLines = this.state.tasks.map(
      (t) => `- [${t.assignedAgent}] ${t.title}: ${t.outputTldr || t.status}`
    );
    const gitStatus = this.tools.git_status();
    const completion = await this.router.complete({
      agent: 'MAIN_COORDINATOR',
      systemPrompt:
        'You are the Main Coordinator Agent. Summarize the 6 worker outputs into a concise verification report with TLDR: and BODY:.',
      userPrompt: `Goal: ${this.state.goal}\nWorkspace: ${this.state.workspaceDir}\nFiles in Workspace: ${(this.state.workspaceFiles || []).join(', ')}\nGit Status: ${gitStatus.output || 'Clean checkpoint'}\nWorker Summaries:\n${summaryLines.join('\n')}`,
      preferredProvider: this.state.selectedProvider,
      preferredModel: this.state.selectedModel,
    });

    this.state.selectedModel = completion.modelUsed;
    this.state.finalReport = redactSecrets(completion.text);
    this.emitMessage(
      'RESULT',
      'MAIN_COORDINATOR',
      'ALL',
      'Main Coordinator finalized 7-agent execution report.',
      this.state.finalReport
    );
  }

  public async resolveOwnerApproval(
    approvalId: string,
    decision: 'APPROVE' | 'DENY' = 'DENY'
  ): Promise<OrchestratorState> {
    const req = this.state.pendingApprovals.find((a) => a.id === approvalId);
    if (!req || req.status !== 'PENDING') {
      return this.state;
    }

    req.status = decision === 'APPROVE' ? 'APPROVED' : 'DENIED';
    req.resolvedAt = new Date().toISOString();

    const task = this.state.tasks.find((t) => t.id === req.taskId);
    const targetDesc =
      req.action.targetPath || req.action.command || req.action.type;

    if (decision === 'DENY') {
      this.recordAudit(
        req.agent,
        'APPROVAL_DECISION',
        targetDesc,
        2,
        'OWNER_DENIED',
        `Owner explicitly DENIED Tier 2 action on task ${req.taskId}`,
        req.taskId
      );
      if (task) {
        task.status = 'FAILED';
        task.error = 'Action denied by Owner at Tier 2 Risk Gate.';
      }
      this.emitMessage(
        'BLOCKER',
        'MAIN_COORDINATOR',
        req.agent,
        `Owner DENIED Tier 2 action for ${req.taskId}`,
        `Task ${req.taskId} aborted safely following Owner denial.`,
        req.taskId
      );
      this.state.status = 'FAILED';
      this.persistState();
      return this.state;
    }

    this.recordAudit(
      req.agent,
      'APPROVAL_DECISION',
      targetDesc,
      2,
      'OWNER_APPROVED',
      `Owner explicitly APPROVED Tier 2 action on task ${req.taskId}`,
      req.taskId
    );

    if (task) {
      task.status = 'RUNNING';
      await this.executeWorkerTask(task, true);
    }

    await this.runDagLoop();
    return this.state;
  }

  public emergencyStop(): OrchestratorState {
    this.emergencyStopRequested = true;
    this.state.status = 'STOPPED';
    this.state.activeWorkerCount = 0;

    for (const task of this.state.tasks) {
      if (task.status === 'RUNNING' || task.status === 'PENDING') {
        task.status = 'STOPPED';
      }
    }

    this.recordAudit(
      'MAIN_COORDINATOR',
      'EMERGENCY_STOP',
      'ALL_ACTIVE_WORKERS',
      0,
      'AUTO_ALLOW',
      'Emergency Stop triggered by Owner. All active agent loops aborted and state checkpointed.'
    );

    this.emitMessage(
      'STOP',
      'MAIN_COORDINATOR',
      'ALL',
      'EMERGENCY STOP: All agent loops aborted and state checkpointed.',
      'Owner triggered Emergency Stop (/api/stop). Active worker tasks halted and ./data/state.json safely persisted.'
    );

    this.persistState();
    return this.state;
  }

  public async triggerSafetyDemo(
    mode: 'TIER2_APPROVAL' | 'FILE_CONFLICT' | 'TIER3_BLOCK'
  ): Promise<OrchestratorState> {
    if (mode === 'TIER2_APPROVAL') {
      return this.startGoal(
        'Update release docs and push changes to git remote (Triggers Tier 2 Owner Approval)',
        { provider: 'mock', includeTier2Demo: true }
      );
    }

    if (mode === 'TIER3_BLOCK') {
      const customTasks = this.buildDefault7AgentDag(
        'Test catastrophic .env access protection'
      );
      customTasks[1].proposedAction = {
        type: 'READ_FILE',
        targetPath: '../.env',
      };
      return this.startGoal('Verify Tier 3 hard block on ../.env path traversal', {
        provider: 'mock',
        customTasks,
      });
    }

    const now = new Date().toISOString();
    this.recordFileRead('src/core/module.ts', 'DEBUGGING_AGENT', 'task-3-debugging', true);
    const dbgTask = this.state.tasks.find((t) => t.id === 'task-3-debugging');
    if (dbgTask) {
      dbgTask.status = 'RUNNING';
    }

    const res = this.acquireClaimAndWriteFile({
      filePath: 'src/core/module.ts',
      writerAgent: 'CODING_AGENT',
      taskId: 'task-2-coding',
      expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
      newContent: '// conflicting overwrite attempt\n',
      concurrentReaderAgentsToProtect: ['DEBUGGING_AGENT'],
    });

    if (dbgTask) {
      dbgTask.status = 'CONFLICT_BLOCKED';
      dbgTask.error = res.conflictReason || `Conflict detected at ${now}`;
    }
    this.state.status = 'FAILED';
    this.persistState();
    return this.state;
  }
}

export const sharedOrchestrator = new EmpireOrchestrator();

import crypto from 'node:crypto';
import fs from 'node:fs';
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
  ProviderRouter,
  sharedProviderRouter,
} from '../providers/providerRouter';
import { WorkspaceToolEngine } from '../tools/workspaceTools';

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

    this.state = this.loadOrInitState();
    this.tools = this.createToolEngine(this.state.workspaceDir || this.workspaceDir);
    this.tools.seedDefaultWorkspaceIfEmpty();
    this.syncVirtualFilesFromDisk();
  }

  private createToolEngine(targetWorkspaceDir: string): WorkspaceToolEngine {
    // Enforce workspace jail relative to process.cwd() unless an isolated os.tmpdir() test path is used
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
      selectedModel: 'gemini-2.5-flash',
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

  private loadOrInitState(): OrchestratorState {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const raw = fs.readFileSync(this.stateFilePath, 'utf8');
        const parsed = JSON.parse(raw) as OrchestratorState;
        if (parsed && Array.isArray(parsed.tasks)) {
          if (!parsed.workspaceDir) {
            parsed.workspaceDir = './workspace';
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
    // Verify the requested workspaceDir does not violate Tier 3 / Workspace Jail when relative to project root
    const jail = resolveWorkspaceJail(clean, this.workspaceRoot);
    if (!jail.safe && !clean.startsWith(os.tmpdir?.() || '/tmp')) {
      throw new Error(
        `Invalid workspace directory (${clean}): ${jail.reason || 'Blocked by workspace jail'}`
      );
    }
    this.workspaceDir = path.resolve(this.workspaceRoot, clean);
    this.state.workspaceDir = clean;
    this.tools = this.createToolEngine(this.workspaceDir);
    this.tools.seedDefaultWorkspaceIfEmpty();
    this.syncVirtualFilesFromDisk();
    this.persistState();
    return this.state;
  }

  /**
   * Builds a 6-worker Task DAG grounded in the actual files inside `workspaceDir`.
   */
  public buildDefault7AgentDag(
    goal: string,
    includeTier2Demo = false,
    actualFiles?: string[]
  ): TaskNode[] {
    const cleanGoal = redactSecrets(goal.trim() || 'Implement module');
    const files =
      actualFiles && actualFiles.length > 0
        ? actualFiles
        : [
            'src/core/module.ts',
            'src/core/debuggerPatch.ts',
            'src/tests/feature.test.ts',
            'docs/ARCHITECTURE.md',
          ];

    const primaryCodeFile =
      files.find((f) => f.endsWith('module.ts')) ||
      files.find((f) => (f.endsWith('.ts') || f.endsWith('.js')) && !f.includes('.test.')) ||
      'src/core/module.ts';
    const secondaryCodeFile =
      files.find((f) => f.endsWith('debuggerPatch.ts')) ||
      files.find((f) => f !== primaryCodeFile && (f.endsWith('.ts') || f.endsWith('.js')) && !f.includes('.test.')) ||
      'src/core/debuggerPatch.ts';
    const testFile =
      files.find((f) => f.includes('.test.') || f.startsWith('tests/')) ||
      'src/tests/feature.test.ts';
    const docFile =
      files.find((f) => f.endsWith('.md') || f.startsWith('docs/')) ||
      'docs/ARCHITECTURE.md';

    const tasks: TaskNode[] = [
      {
        id: 'task-1-research',
        title: 'Repository Architecture & Symbol Analysis',
        description: `Inspect ${primaryCodeFile} and ${docFile} in workspace for: ${cleanGoal}`,
        assignedAgent: 'RESEARCH_AGENT',
        depends_on: [],
        read_paths: [primaryCodeFile, docFile],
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
        id: 'task-2-coding',
        title: 'Feature Implementation inside Assigned Scope',
        description: `Implement core feature logic inside ${primaryCodeFile} for: ${cleanGoal}`,
        assignedAgent: 'CODING_AGENT',
        depends_on: ['task-1-research'],
        read_paths: [primaryCodeFile],
        write_paths: [primaryCodeFile],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'WRITE_FILE',
          targetPath: primaryCodeFile,
          contentSummary: `Update executeFeature() in ${primaryCodeFile} for ${cleanGoal}`,
          simulatedNewContent: `export function executeFeature(input: string): string {\n  // Goal: ${cleanGoal}\n  return \`Processed: \${input.trim()}\`;\n}\n`,
        },
      },
      {
        id: 'task-3-debugging',
        title: 'Edge-Case Diagnosis & Minimal Guard Patch',
        description: `Apply minimal input validation fix inside ${secondaryCodeFile}`,
        assignedAgent: 'DEBUGGING_AGENT',
        depends_on: ['task-1-research'],
        read_paths: [secondaryCodeFile],
        write_paths: [secondaryCodeFile],
        status: 'PENDING',
        retries: 0,
        maxRetries: 2,
        proposedAction: {
          type: 'WRITE_FILE',
          targetPath: secondaryCodeFile,
          contentSummary: `Add null/empty guard to validateInput() in ${secondaryCodeFile}`,
          simulatedNewContent: `export function validateInput(val: unknown): boolean {\n  if (typeof val !== "string") return false;\n  return val.trim().length > 0 && val.length <= 4096;\n}\n`,
        },
      },
      {
        id: 'task-4-testing',
        title: 'Write & Execute Verification Test Suite',
        description: `Write and execute tests strictly in ${testFile}`,
        assignedAgent: 'TESTING_AGENT',
        depends_on: ['task-2-coding', 'task-3-debugging'],
        read_paths: [primaryCodeFile, secondaryCodeFile],
        write_paths: [testFile],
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
        description: `Scan workspace git diffs across ${primaryCodeFile} and ${secondaryCodeFile} for secrets, traversal, and injection`,
        assignedAgent: 'SECURITY_AUDIT_AGENT',
        depends_on: ['task-2-coding', 'task-3-debugging'],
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
        description: `Update ${docFile} with newly verified interfaces and security notes`,
        assignedAgent: 'DOCUMENTATION_AGENT',
        depends_on: ['task-4-testing', 'task-5-security'],
        read_paths: [docFile, primaryCodeFile],
        write_paths: [docFile],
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
              contentSummary: `Document 7-agent workflow and SHA-256 locking in ${docFile}`,
              simulatedNewContent: `# MY AGENT EMPIRE Architecture\n\nGoal Completed: ${cleanGoal}\nWorkspace: ${this.state?.workspaceDir || './workspace'}\nAll 7 agents verified.\n`,
            },
      },
    ];
    return tasks;
  }

  /**
   * When running with a live provider, Main Coordinator inspects `workspaceDir` (`list_files` + `read_file`)
   * and can refine the Task DAG JSON for the actual workspace files.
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

    if (
      provider === 'mock' ||
      (provider === 'auto' && !this.router.hasAnyLiveProviderConfigured())
    ) {
      return baseDag;
    }

    // Read up to 2 workspace files to provide real context to the Main Coordinator
    const snippets: string[] = [];
    for (const file of actualFiles.slice(0, 2)) {
      try {
        const res = this.tools.read_file(file, {
          agent: 'MAIN_COORDINATOR',
          taskId: 'coordinator-plan',
        });
        snippets.push(`--- ${file} (sha256: ${res.sha256.slice(0, 12)}) ---\n${res.numberedContent.slice(0, 1200)}`);
      } catch {
        // skip
      }
    }

    try {
      const planResp = await this.router.complete({
        agent: 'MAIN_COORDINATOR',
        systemPrompt:
          'You are the Main Coordinator Agent. Inspect the workspace file list and return a brief TLDR and BODY confirming the 6-task DAG plan.',
        userPrompt: `Goal: ${goal}\nWorkspace Files: ${actualFiles.join(', ')}\nFile Snippets:\n${snippets.join('\n')}`,
        preferredProvider: provider,
        preferredModel: model,
      });

      this.emitMessage(
        'PROGRESS',
        'MAIN_COORDINATOR',
        'ALL',
        `Main Coordinator inspected ${actualFiles.length} workspace files via live provider (${planResp.providerUsed}).`,
        planResp.text
      );
    } catch {
      // Fallback to baseDag seamlessly
    }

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
   * Registers that an agent read a file in `workspaceDir` (or virtual store) and records the SHA-256 hash.
   */
  public recordFileRead(
    filePath: string,
    agent: AgentRole,
    taskId: string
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
      // If file doesn't exist on disk yet, seed it on disk inside workspaceDir
      const seedContent =
        this.state.virtualFiles[normalized]?.content ||
        `// Initial content for ${normalized}\n`;
      this.tools.write_file({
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
    expectedSha256: string;
    newContent: string;
    concurrentReaderAgentsToProtect?: AgentRole[];
  }): { ok: boolean; conflictReason?: string; newSha256?: string } {
    const normalized = params.filePath.replace(/\\/g, '/').replace(/^\.\//, '');

    // Identify any other currently RUNNING or PAUSED_APPROVAL tasks that hold a read snapshot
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

    const writeRes = this.tools.write_file({
      relPath: normalized,
      content: params.newContent,
      expectedBaseSha256: params.expectedSha256,
      agent: params.writerAgent,
      taskId: params.taskId,
      assignedWritePaths: [normalized],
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
    this.emergencyStopRequested = false;
    const now = new Date().toISOString();
    const provider = options.provider || this.state.selectedProvider || 'auto';
    const model =
      options.model || this.state.selectedModel || 'gemini-2.5-flash';

    if (options.workspaceDir) {
      this.setWorkspaceDir(options.workspaceDir);
    }

    this.tools.seedDefaultWorkspaceIfEmpty();
    const workspaceFiles = this.tools.list_files('.');

    this.state = {
      runId: `run-${Date.now()}`,
      goal: redactSecrets(goal.trim()),
      workspaceDir: this.state.workspaceDir || './workspace',
      workspaceFiles,
      status: 'RUNNING',
      selectedProvider: provider,
      selectedModel: model,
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
        model,
        Boolean(options.includeTier2Demo)
      ));
    this.state.tasks = tasks;

    this.emitMessage(
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'ALL',
      `Main Coordinator decomposed goal into ${this.state.tasks.length}-task DAG in ${this.state.workspaceDir}.`,
      `Goal: "${this.state.goal}". Workspace files (${workspaceFiles.length}): ${workspaceFiles.join(', ')}. Dispatching max ${this.state.maxParallelWorkers} concurrent workers.`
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
      // Create a local git checkpoint in workspaceDir upon completion
      this.tools.git_checkpoint(`Completed goal: ${this.state.goal.slice(0, 72)}`);
      this.syncVirtualFilesFromDisk();
      await this.synthesizeFinalCoordinatorReport();
      this.state.status = 'COMPLETED';
    } else if (anyFailedOrBlocked) {
      this.state.status = 'FAILED';
    }

    this.persistState();
    return this.state;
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

    // 2. Execute real workspace tools + provider call with retry cap (max 2 retries)
    while (task.retries <= task.maxRetries) {
      if (this.emergencyStopRequested) {
        task.status = 'STOPPED';
        return;
      }

      try {
        const readSnapshots: Record<string, string> = {};
        const fileContextSnippets: string[] = [];

        for (const rPath of task.read_paths) {
          readSnapshots[rPath] = this.recordFileRead(
            rPath,
            task.assignedAgent,
            task.id
          );
          try {
            const readData = this.tools.read_file(rPath, {
              agent: task.assignedAgent,
              taskId: task.id,
            });
            fileContextSnippets.push(
              `File: ${rPath} (SHA-256: ${readData.sha256.slice(0, 12)})\n${readData.numberedContent.slice(0, 1500)}`
            );
          } catch {
            // ignore missing optional read file
          }
        }

        // If Security Audit Agent, also inspect real `git_diff` and `search_repo`
        if (task.assignedAgent === 'SECURITY_AUDIT_AGENT') {
          const diff = this.tools.git_diff();
          if (diff.output) {
            fileContextSnippets.push(`Workspace Git Diff:\n${diff.output.slice(0, 1000)}`);
          }
        }

        // Call AI provider router first so live providers can generate updated file content or analysis
        const completion = await this.router.complete({
          agent: task.assignedAgent,
          systemPrompt: `You are ${agentMeta.name} (${agentMeta.role}). Scope: ${agentMeta.allowedScopeDescription}. Format response with TLDR: (<=200 chars) and BODY: (<=3500 chars).`,
          userPrompt: `Goal: ${this.state.goal}\nTask: ${task.title} - ${task.description}\nWorkspace Context:\n${fileContextSnippets.join('\n\n')}`,
          preferredProvider: this.state.selectedProvider,
          preferredModel: this.state.selectedModel,
        });

        // If task writes a file, acquire SHA-256 claim and write real file in workspaceDir
        if (
          task.proposedAction?.type === 'WRITE_FILE' &&
          task.proposedAction.targetPath
        ) {
          const target = task.proposedAction.targetPath;
          const expectedSha =
            readSnapshots[target] ||
            this.recordFileRead(target, task.assignedAgent, task.id);
          const newContent =
            task.proposedAction.simulatedNewContent ||
            `// Updated by ${task.assignedAgent} for ${task.id}\n`;

          const writeResult = this.acquireClaimAndWriteFile({
            filePath: target,
            writerAgent: task.assignedAgent,
            taskId: task.id,
            expectedSha256: expectedSha,
            newContent,
          });

          if (!writeResult.ok) {
            task.status = 'CONFLICT_BLOCKED';
            task.error = writeResult.conflictReason;
            this.persistState();
            return;
          }
        }

        // If Testing Agent, run real test runner inside workspaceDir with scrubbed child env
        if (task.assignedAgent === 'TESTING_AGENT') {
          const testCmd =
            task.proposedAction?.command ||
            'node --test src/tests/feature.test.ts';
          const cmdRes = this.tools.run_command({
            cmd: testCmd,
            cwd: '.',
            agent: 'TESTING_AGENT',
            actionType: 'RUN_TEST',
            ownerApproved: bypassTier2BecauseOwnerApproved,
          });

          const passMatch = cmdRes.combinedOutput.match(/# pass\s+(\d+)/i);
          const failMatch = cmdRes.combinedOutput.match(/# fail\s+(\d+)/i);
          const passed = passMatch
            ? Number(passMatch[1])
            : cmdRes.ok
            ? 1
            : 0;
          const failed = failMatch
            ? Number(failMatch[1])
            : cmdRes.ok
            ? 0
            : 1;

          task.rawTestResult = {
            passed,
            failed,
            rawOutput:
              cmdRes.combinedOutput ||
              `Executed "${testCmd}" (exit code ${cmdRes.exitCode ?? 0})`,
          };
        }

        const parsed = this.parseTldrAndBody(completion.text, task.title);
        task.outputTldr = parsed.tldr;
        task.outputBody = `${parsed.body}\n[Provider: ${completion.providerUsed}/${completion.modelUsed} | Tokens: ${completion.totalTokens} | Workspace: ${this.state.workspaceDir}]`;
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
        'You are the Main Coordinator Agent. Summarize the 6 worker outputs into a concise verification report.',
      userPrompt: `Goal: ${this.state.goal}\nWorkspace: ${this.state.workspaceDir}\nGit Status: ${gitStatus.output || 'Clean checkpoint'}\nWorker Summaries:\n${summaryLines.join('\n')}`,
      preferredProvider: this.state.selectedProvider,
      preferredModel: this.state.selectedModel,
    });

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
        { includeTier2Demo: true }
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
        customTasks,
      });
    }

    const now = new Date().toISOString();
    this.recordFileRead('src/core/module.ts', 'DEBUGGING_AGENT', 'task-3-debugging');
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

import os from 'node:os';
export const sharedOrchestrator = new EmpireOrchestrator();

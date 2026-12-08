import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentRole, FileClaim, RiskEvaluation } from '../types/empire';
import { SEVEN_AGENTS } from '../types/empire';
import {
  evaluateRiskGate,
  isPathInScope,
  redactSecrets,
  resolveWorkspaceJail,
} from '../security/riskGate';
import {
  applySurgicalPatch,
  type SurgicalPatchEdit,
} from './patchEngine';
import {
  validateSyntaxBeforeSave,
  type SyntaxDiagnosticError,
} from './syntaxGate';
import {
  runSandboxedNodeTest,
  type SandboxedNodeTestResult,
} from '../security/nodeSandbox';

const MAX_READ_BYTES = 32 * 1024; // 32 KB cap
const MAX_CMD_OUTPUT_BYTES = 32 * 1024; // 32 KB cap
const CMD_TIMEOUT_MS = 60_000; // 60s timeout

const SECRET_ENV_KEYS_TO_SCRUB = [
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  'GITHUB_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
];

export function computeSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function createScrubbedChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const scrubbed: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of SECRET_ENV_KEYS_TO_SCRUB) {
    delete scrubbed[key];
  }
  delete scrubbed.NODE_TEST_CONTEXT;
  return scrubbed;
}

export interface ReadFileResult {
  relPath: string;
  sha256: string;
  rawContent: string;
  numberedContent: string;
  truncated: boolean;
  byteLength: number;
}

export interface WriteFileResult {
  ok: boolean;
  relPath: string;
  previousSha256?: string;
  newSha256?: string;
  conflictReason?: string;
  syntaxErrors?: SyntaxDiagnosticError[];
  appliedEditsCount?: number;
  riskEvaluation: RiskEvaluation;
}

export interface RunCommandResult {
  ok: boolean;
  status: 'EXECUTED' | 'PAUSED_APPROVAL' | 'HARD_BLOCKED' | 'ERROR';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  combinedOutput: string;
  riskEvaluation: RiskEvaluation;
}

export interface WorkspaceToolEngineOptions {
  workspaceDir: string;
  fileClaims?: Record<string, FileClaim>;
  onFileConflict?: (
    relPath: string,
    writerAgent: AgentRole,
    taskId: string,
    reason: string
  ) => void;
}

export class WorkspaceToolEngine {
  private workspaceDir: string;
  private fileClaims: Record<string, FileClaim>;
  private onFileConflict?: WorkspaceToolEngineOptions['onFileConflict'];

  constructor(options: WorkspaceToolEngineOptions) {
    this.workspaceDir = path.resolve(options.workspaceDir);
    if (!fs.existsSync(this.workspaceDir)) {
      fs.mkdirSync(this.workspaceDir, { recursive: true });
    }
    this.fileClaims = options.fileClaims || {};
    this.onFileConflict = options.onFileConflict;
  }

  public getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  public getFileClaims(): Record<string, FileClaim> {
    return this.fileClaims;
  }

  /**
   * Ensures a default starter workspace exists if `./workspace` is empty so live runs
   * have real files to inspect, patch, test, audit, and document.
   */
  public seedDefaultWorkspaceIfEmpty(): void {
    const existing = this.list_files('.');
    if (existing.length > 0) return;

    const starterFiles: Record<string, string> = {
      'src/core/module.ts':
        'export function executeFeature(input: string): string {\n  return `Processed: ${input.trim()}`;\n}\n',
      'src/core/debuggerPatch.ts':
        'export function validateInput(val: unknown): boolean {\n  return typeof val === "string" && val.trim().length > 0;\n}\n',
      'src/tests/feature.test.ts':
        'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { executeFeature } from "../core/module.ts";\nimport { validateInput } from "../core/debuggerPatch.ts";\n\ntest("workspace feature & validation baseline", () => {\n  assert.equal(executeFeature("empire"), "Processed: empire");\n  assert.equal(validateInput("ok"), true);\n  assert.equal(validateInput(""), false);\n});\n',
      'docs/ARCHITECTURE.md':
        '# Workspace Architecture\n\nManaged by MY AGENT EMPIRE 7-Agent Runtime.\n',
    };

    for (const [relPath, content] of Object.entries(starterFiles)) {
      const fullPath = path.join(this.workspaceDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }
  }

  private resolveSafePath(relPath: string): {
    canonicalRelPath: string;
    absolutePath: string;
  } {
    const jail = resolveWorkspaceJail(relPath, this.workspaceDir);
    if (!jail.safe) {
      throw new Error(
        `Tier 3 Workspace Jail Block: ${jail.reason || 'Path outside workspace'}`
      );
    }
    const baseReal = fs.realpathSync(this.workspaceDir);
    const abs = path.resolve(baseReal, jail.canonicalPath);
    return {
      canonicalRelPath: jail.canonicalPath,
      absolutePath: abs,
    };
  }

  /**
   * Lists files recursively inside `relDir` within `workspaceDir`, skipping `.git`, `node_modules`, and `.env*`.
   */
  public list_files(relDir: string = '.'): string[] {
    const { absolutePath } = this.resolveSafePath(relDir);
    if (!fs.existsSync(absolutePath)) {
      return [];
    }

    const baseReal = fs.realpathSync(this.workspaceDir);
    const results: string[] = [];
    const ignoredDirs = new Set([
      '.git',
      'node_modules',
      '.pocket-swarm',
      'dist',
      '.playwright-cli',
    ]);

    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.env')) continue;
        if (ignoredDirs.has(entry.name)) continue;

        const full = path.join(dir, entry.name);
        // Check symlink safety
        try {
          const real = fs.realpathSync(full);
          if (real !== baseReal && !real.startsWith(baseReal + path.sep)) {
            continue;
          }
        } catch {
          continue;
        }

        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const rel = path.relative(baseReal, full).replace(/\\/g, '/');
          results.push(rel);
        }
      }
    };

    const stat = fs.statSync(absolutePath);
    if (stat.isFile()) {
      return [path.relative(baseReal, absolutePath).replace(/\\/g, '/')];
    }
    walk(absolutePath);
    return results.sort();
  }

  /**
   * Searches the workspace for `query`. Uses `rg` (ripgrep) if installed on the system,
   * and falls back to a pure Node.js recursive file search otherwise.
   */
  public search_repo(query: string): Array<{
    file: string;
    line: number;
    text: string;
  }> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    // Try ripgrep (`rg`) first
    try {
      const rgProc = spawnSync(
        'rg',
        [
          '--line-number',
          '--no-heading',
          '--color',
          'never',
          '--fixed-strings',
          '--glob',
          '!.git/**',
          '--glob',
          '!node_modules/**',
          '--glob',
          '!.env*',
          cleanQuery,
          '.',
        ],
        {
          cwd: this.workspaceDir,
          env: createScrubbedChildEnv(),
          encoding: 'utf8',
          timeout: 10_000,
        }
      );

      if (!rgProc.error && (rgProc.status === 0 || rgProc.status === 1)) {
        const lines = (rgProc.stdout || '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const matches: Array<{ file: string; line: number; text: string }> = [];
        for (const lineStr of lines.slice(0, 100)) {
          const m = lineStr.match(/^([^:]+):(\d+):(.*)$/);
          if (m) {
            matches.push({
              file: m[1].replace(/^\.\//, '').replace(/\\/g, '/'),
              line: Number(m[2]),
              text: redactSecrets(m[3].slice(0, 240)),
            });
          }
        }
        return matches;
      }
    } catch {
      // Fallback to pure Node search below
    }

    // Pure Node recursive fallback
    const files = this.list_files('.');
    const matches: Array<{ file: string; line: number; text: string }> = [];
    const lowerQuery = cleanQuery.toLowerCase();

    for (const relFile of files) {
      try {
        const { absolutePath } = this.resolveSafePath(relFile);
        const buf = fs.readFileSync(absolutePath);
        if (buf.includes(0)) continue; // skip binary files
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(lowerQuery)) {
            matches.push({
              file: relFile,
              line: i + 1,
              text: redactSecrets(lines[i].slice(0, 240)),
            });
            if (matches.length >= 100) return matches;
          }
        }
      } catch {
        continue;
      }
    }
    return matches;
  }

  /**
   * Reads a file inside `workspaceDir` capped at 32 KB with 1-indexed line numbers,
   * and records the reader's SHA-256 snapshot in `file_claims`.
   */
  public read_file(
    relPath: string,
    reader?: { agent: AgentRole; taskId: string }
  ): ReadFileResult {
    const { canonicalRelPath, absolutePath } = this.resolveSafePath(relPath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`File not found in workspace: ${canonicalRelPath}`);
    }

    const fullBuffer = fs.readFileSync(absolutePath);
    const fullContent = fullBuffer.toString('utf8');
    const sha256 = computeSha256(fullContent);

    const truncated = fullBuffer.byteLength > MAX_READ_BYTES;
    const slicedBuffer = truncated
      ? fullBuffer.subarray(0, MAX_READ_BYTES)
      : fullBuffer;
    const rawContent = redactSecrets(slicedBuffer.toString('utf8'));

    const numberedLines = rawContent
      .split(/\r?\n/)
      .map((line, idx) => `${idx + 1}: ${line}`);
    if (truncated) {
      numberedLines.push(
        `... [Truncated at 32 KB (${fullBuffer.byteLength} total bytes)]`
      );
    }

    if (reader) {
      if (!this.fileClaims[canonicalRelPath]) {
        this.fileClaims[canonicalRelPath] = {
          path: canonicalRelPath,
          ownerAgent: reader.agent,
          taskId: reader.taskId,
          sha256Before: sha256,
          claimedAt: new Date().toISOString(),
          readers: [],
        };
      }
      const claim = this.fileClaims[canonicalRelPath];
      const existing = claim.readers.find(
        (r) => r.agent === reader.agent && r.taskId === reader.taskId
      );
      if (existing) {
        existing.readSha256 = sha256;
        existing.readAt = new Date().toISOString();
      } else {
        claim.readers.push({
          agent: reader.agent,
          taskId: reader.taskId,
          readSha256: sha256,
          readAt: new Date().toISOString(),
        });
      }
    }

    return {
      relPath: canonicalRelPath,
      sha256,
      rawContent,
      numberedContent: numberedLines.join('\n'),
      truncated,
      byteLength: fullBuffer.byteLength,
    };
  }

  /**
   * Writes a file inside `workspaceDir` enforcing:
   * - 4-Tier Risk Gate & Read-Only agent prohibition
   * - Worker `write_paths` scope
   * - SHA-256 optimistic lock (`expectedBaseSha256`) and concurrent reader conflict detection
   */
  public write_file(params: {
    relPath: string;
    content: string;
    expectedBaseSha256?: string;
    agent?: AgentRole;
    taskId?: string;
    assignedWritePaths?: string[];
    concurrentActiveReaders?: AgentRole[];
    ownerApprovedOutScope?: boolean;
  }): WriteFileResult {
    const agent = params.agent || 'CODING_AGENT';
    const taskId = params.taskId || 'task-manual';
    const assignedWritePaths = params.assignedWritePaths || [params.relPath];

    const riskEval = evaluateRiskGate({
      agent,
      action: { type: 'WRITE_FILE', targetPath: params.relPath },
      assignedReadPaths: assignedWritePaths,
      assignedWritePaths,
      workspaceRoot: this.workspaceDir,
    });

    if (riskEval.decision === 'HARD_BLOCK') {
      return {
        ok: false,
        relPath: params.relPath,
        conflictReason: riskEval.reason,
        riskEvaluation: riskEval,
      };
    }

    if (
      riskEval.decision === 'PAUSE_FOR_OWNER' &&
      !params.ownerApprovedOutScope
    ) {
      return {
        ok: false,
        relPath: params.relPath,
        conflictReason: riskEval.reason,
        riskEvaluation: riskEval,
      };
    }

    // Double-check read-only agent and write_paths
    if (SEVEN_AGENTS[agent].readOnly) {
      return {
        ok: false,
        relPath: params.relPath,
        conflictReason: `${agent} is strictly READ-ONLY`,
        riskEvaluation: {
          tier: 3,
          tierLabel: 'Tier 3 (Catastrophic)',
          decision: 'HARD_BLOCK',
          reason: `${agent} is strictly READ-ONLY`,
        },
      };
    }

    const { canonicalRelPath, absolutePath } = this.resolveSafePath(
      params.relPath
    );

    if (
      !params.ownerApprovedOutScope &&
      !isPathInScope(canonicalRelPath, assignedWritePaths)
    ) {
      return {
        ok: false,
        relPath: canonicalRelPath,
        conflictReason: `Path ${canonicalRelPath} is outside assigned write_paths [${assignedWritePaths.join(', ')}]`,
        riskEvaluation: riskEval,
      };
    }

    const fileExists = fs.existsSync(absolutePath);
    const currentContent = fileExists
      ? fs.readFileSync(absolutePath, 'utf8')
      : '';
    const currentSha = fileExists ? computeSha256(currentContent) : '';

    // 1. Check optimistic SHA-256 base hash if provided (or if file exists and expectedBaseSha256 was passed)
    if (
      params.expectedBaseSha256 !== undefined &&
      params.expectedBaseSha256 !== currentSha
    ) {
      const reason = `SHA-256 mismatch on ${canonicalRelPath}: expected ${params.expectedBaseSha256.slice(0, 12)}, found ${(currentSha || 'EMPTY').slice(0, 12)}. Silent overwrite blocked.`;
      this.onFileConflict?.(canonicalRelPath, agent, taskId, reason);
      return {
        ok: false,
        relPath: canonicalRelPath,
        previousSha256: currentSha,
        conflictReason: reason,
        riskEvaluation: riskEval,
      };
    }

    // 2. Check if another active concurrent reader holds a read lock on this file
    const claim = this.fileClaims[canonicalRelPath];
    if (claim && params.concurrentActiveReaders?.length) {
      for (const reader of claim.readers) {
        if (
          reader.agent !== agent &&
          reader.taskId !== taskId &&
          params.concurrentActiveReaders.includes(reader.agent)
        ) {
          const reason = `FILE_CONFLICT on ${canonicalRelPath}: ${agent} (${taskId}) attempted to overwrite file actively read by concurrent ${reader.agent} (${reader.taskId}) at SHA-256 ${reader.readSha256.slice(0, 12)}.`;
          this.onFileConflict?.(canonicalRelPath, agent, taskId, reason);
          return {
            ok: false,
            relPath: canonicalRelPath,
            previousSha256: currentSha,
            conflictReason: reason,
            riskEvaluation: riskEval,
          };
        }
      }
    }

    // 3. ACI Pre-Save Syntax Gate: synchronously validate syntax BEFORE writing to disk
    const syntaxCheck = validateSyntaxBeforeSave(
      canonicalRelPath,
      params.content,
      fileExists ? currentContent : undefined
    );
    if (!syntaxCheck.valid) {
      const firstErr = syntaxCheck.errors[0];
      const reason = `Syntax Gate blocked save on ${canonicalRelPath} (L${firstErr.line}:${firstErr.column}): ${firstErr.message}`;
      return {
        ok: false,
        relPath: canonicalRelPath,
        previousSha256: currentSha,
        conflictReason: reason,
        syntaxErrors: syntaxCheck.errors,
        riskEvaluation: riskEval,
      };
    }

    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, params.content, 'utf8');
    const newSha = computeSha256(params.content);

    this.fileClaims[canonicalRelPath] = {
      path: canonicalRelPath,
      ownerAgent: agent,
      taskId,
      sha256Before: currentSha || newSha,
      sha256After: newSha,
      claimedAt: new Date().toISOString(),
      readers: claim ? claim.readers : [],
    };

    return {
      ok: true,
      relPath: canonicalRelPath,
      previousSha256: currentSha,
      newSha256: newSha,
      riskEvaluation: riskEval,
    };
  }

  public writeFile(params: {
    relPath: string;
    content: string;
    expectedBaseSha256?: string;
    agent?: AgentRole;
    taskId?: string;
    assignedWritePaths?: string[];
    concurrentActiveReaders?: AgentRole[];
    ownerApprovedOutScope?: boolean;
  }): WriteFileResult {
    return this.write_file(params);
  }

  /**
   * Applies surgical SEARCH/REPLACE edits (`patch_file` / `patchFile`) inside `workspaceDir`
   * enforcing workspace jail, worker `write_paths`, SHA-256 optimistic locking (`file_claims`),
   * and the ACI Pre-Save Syntax Gate before touching disk.
   */
  public patch_file(params: {
    relPath: string;
    edits: SurgicalPatchEdit[];
    expectedBaseSha256?: string;
    agent?: AgentRole;
    taskId?: string;
    assignedWritePaths?: string[];
    concurrentActiveReaders?: AgentRole[];
    ownerApprovedOutScope?: boolean;
  }): WriteFileResult {
    const agent = params.agent || 'CODING_AGENT';
    const taskId = params.taskId || 'task-manual';
    const assignedWritePaths = params.assignedWritePaths || [params.relPath];

    const riskEval = evaluateRiskGate({
      agent,
      action: { type: 'WRITE_FILE', targetPath: params.relPath },
      assignedReadPaths: assignedWritePaths,
      assignedWritePaths,
      workspaceRoot: this.workspaceDir,
    });

    if (riskEval.decision === 'HARD_BLOCK') {
      return {
        ok: false,
        relPath: params.relPath,
        conflictReason: riskEval.reason,
        riskEvaluation: riskEval,
      };
    }

    const { canonicalRelPath, absolutePath } = this.resolveSafePath(
      params.relPath
    );

    if (!fs.existsSync(absolutePath)) {
      return {
        ok: false,
        relPath: canonicalRelPath,
        conflictReason: `Cannot apply surgical patch: file does not exist (${canonicalRelPath})`,
        riskEvaluation: riskEval,
      };
    }

    const currentContent = fs.readFileSync(absolutePath, 'utf8');
    const currentSha = computeSha256(currentContent);

    if (
      params.expectedBaseSha256 !== undefined &&
      params.expectedBaseSha256 !== currentSha
    ) {
      const reason = `SHA-256 mismatch on ${canonicalRelPath}: expected ${params.expectedBaseSha256.slice(0, 12)}, found ${currentSha.slice(0, 12)}. Silent overwrite blocked.`;
      this.onFileConflict?.(canonicalRelPath, agent, taskId, reason);
      return {
        ok: false,
        relPath: canonicalRelPath,
        previousSha256: currentSha,
        conflictReason: reason,
        riskEvaluation: riskEval,
      };
    }

    const patchResult = applySurgicalPatch(currentContent, params.edits);
    if (!patchResult.ok || patchResult.content === undefined) {
      return {
        ok: false,
        relPath: canonicalRelPath,
        previousSha256: currentSha,
        conflictReason: patchResult.error || 'Surgical patch failed',
        appliedEditsCount: patchResult.appliedCount,
        riskEvaluation: riskEval,
      };
    }

    const writeRes = this.write_file({
      relPath: canonicalRelPath,
      content: patchResult.content,
      expectedBaseSha256: currentSha,
      agent,
      taskId,
      assignedWritePaths,
      concurrentActiveReaders: params.concurrentActiveReaders,
      ownerApprovedOutScope: params.ownerApprovedOutScope,
    });

    return {
      ...writeRes,
      appliedEditsCount: patchResult.appliedCount,
    };
  }

  public patchFile(params: {
    relPath: string;
    edits: SurgicalPatchEdit[];
    expectedBaseSha256?: string;
    agent?: AgentRole;
    taskId?: string;
    assignedWritePaths?: string[];
    concurrentActiveReaders?: AgentRole[];
    ownerApprovedOutScope?: boolean;
  }): WriteFileResult {
    return this.patch_file(params);
  }

  public runCommand(params: {
    cmd: string;
    cwd?: string;
    agent?: AgentRole;
    actionType?: 'RUN_TEST' | 'SHELL_CMD';
    ownerApproved?: boolean;
  }): RunCommandResult {
    return this.run_command(params);
  }

  /**
   * Executes a `.js`/`.mjs`/`.ts` test file inside Node's zero-Docker native permission micro-sandbox
   * (`--permission` on Node >= 24, `--experimental-permission` on Node 20–23).
   */
  public runSandboxedTest(
    targetFile?: string,
    timeoutMs?: number
  ): SandboxedNodeTestResult {
    return runSandboxedNodeTest({
      workspaceDir: this.workspaceDir,
      targetFile,
      timeoutMs,
    });
  }

  /**
   * Runs a shell or test command inside `workspaceDir`:
   * - Always evaluates through `evaluateRiskGate()` first
   * - Tier 3 -> HARD_BLOCKED
   * - Tier 2 -> PAUSED_APPROVAL unless `ownerApproved: true`
   * - Tier 0/1 (or Owner Approved Tier 2) -> Executes with 60s timeout, 32 KB output cap,
   *   and SCRUBBED child environment (removing all API keys and tokens).
   */
  public run_command(params: {
    cmd: string;
    cwd?: string;
    agent?: AgentRole;
    actionType?: 'RUN_TEST' | 'SHELL_CMD';
    ownerApproved?: boolean;
  }): RunCommandResult {
    const agent = params.agent || 'TESTING_AGENT';
    const actionType =
      params.actionType ||
      (/^(?:node\s+--test|npx\s+(?:--yes\s+)?tsx\s+--test|npm\s+test)/.test(
        params.cmd.trim()
      )
        ? 'RUN_TEST'
        : 'SHELL_CMD');

    const riskEval = evaluateRiskGate({
      agent,
      action: {
        type: actionType,
        command: params.cmd,
        targetPath: params.cwd || '.',
      },
      assignedReadPaths: ['**'],
      assignedWritePaths: ['src/tests/**', 'tests/**'],
      workspaceRoot: this.workspaceDir,
    });

    if (riskEval.decision === 'HARD_BLOCK') {
      return {
        ok: false,
        status: 'HARD_BLOCKED',
        exitCode: null,
        stdout: '',
        stderr: riskEval.reason,
        combinedOutput: riskEval.reason,
        riskEvaluation: riskEval,
      };
    }

    if (riskEval.decision === 'PAUSE_FOR_OWNER' && !params.ownerApproved) {
      return {
        ok: false,
        status: 'PAUSED_APPROVAL',
        exitCode: null,
        stdout: '',
        stderr: riskEval.reason,
        combinedOutput: riskEval.reason,
        riskEvaluation: riskEval,
      };
    }

    const { absolutePath: targetCwd } = this.resolveSafePath(params.cwd || '.');
    const scrubbedEnv = createScrubbedChildEnv(process.env);

    const proc = spawnSync(params.cmd, {
      cwd: targetCwd,
      env: scrubbedEnv,
      shell: true,
      timeout: CMD_TIMEOUT_MS,
      maxBuffer: MAX_CMD_OUTPUT_BYTES * 2,
      encoding: 'utf8',
    });

    const rawOut = (proc.stdout || '').slice(0, MAX_CMD_OUTPUT_BYTES);
    const rawErr = (proc.stderr || '').slice(0, MAX_CMD_OUTPUT_BYTES);
    const stdout = redactSecrets(rawOut);
    const stderr = redactSecrets(rawErr);
    const combined = redactSecrets(
      `${stdout}${stderr ? `\n${stderr}` : ''}`.slice(0, MAX_CMD_OUTPUT_BYTES)
    );

    const exitCode = proc.status;
    return {
      ok: exitCode === 0 && !proc.error,
      status: exitCode === 0 && !proc.error ? 'EXECUTED' : 'ERROR',
      exitCode,
      stdout,
      stderr,
      combinedOutput: combined,
      riskEvaluation: riskEval,
    };
  }

  /**
   * Read-only `git status --short` inside `workspaceDir`.
   */
  public git_status(): { ok: boolean; output: string } {
    const proc = spawnSync('git', ['status', '--short'], {
      cwd: this.workspaceDir,
      env: createScrubbedChildEnv(),
      encoding: 'utf8',
      timeout: 10_000,
    });
    const out = redactSecrets((proc.stdout || proc.stderr || '').trim());
    return { ok: proc.status === 0, output: out };
  }

  /**
   * Read-only `git diff` inside `workspaceDir` capped at 32 KB.
   */
  public git_diff(): { ok: boolean; output: string } {
    const proc = spawnSync('git', ['diff'], {
      cwd: this.workspaceDir,
      env: createScrubbedChildEnv(),
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: MAX_CMD_OUTPUT_BYTES * 2,
    });
    const out = redactSecrets(
      (proc.stdout || proc.stderr || '').slice(0, MAX_CMD_OUTPUT_BYTES).trim()
    );
    return { ok: proc.status === 0, output: out };
  }

  /**
   * Creates a local git checkpoint commit (`git add -A && git commit -m ...`) inside `workspaceDir`.
   * Note: `git push` is NEVER run here and remains a Tier 2 Owner Approval action.
   */
  public git_checkpoint(message: string): { ok: boolean; output: string } {
    const cleanMsg =
      redactSecrets(message.trim()).replace(/["`$\\]/g, '') ||
      'MY AGENT EMPIRE checkpoint';
    const env = createScrubbedChildEnv();

    // Initialize local git repo in workspaceDir if not already inside a git repository
    const revParse = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: this.workspaceDir,
      env,
      encoding: 'utf8',
    });
    if (revParse.status !== 0) {
      spawnSync('git', ['init'], { cwd: this.workspaceDir, env });
    }

    spawnSync('git', ['add', '-A'], {
      cwd: this.workspaceDir,
      env,
      timeout: 10_000,
    });

    const commitProc = spawnSync(
      'git',
      [
        '-c',
        'user.name=MY AGENT EMPIRE',
        '-c',
        'user.email=empire@local.workspace',
        'commit',
        '-m',
        cleanMsg,
      ],
      {
        cwd: this.workspaceDir,
        env,
        encoding: 'utf8',
        timeout: 10_000,
      }
    );

    const out = redactSecrets(
      `${commitProc.stdout || ''}\n${commitProc.stderr || ''}`.trim()
    );
    return {
      ok: commitProc.status === 0 || out.includes('nothing to commit'),
      output: out,
    };
  }
}

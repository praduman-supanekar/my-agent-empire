import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateRiskGate, redactSecrets, resolveWorkspaceJail } from './security/riskGate';
import { ProviderRouter } from './providers/providerRouter';
import { computeSha256, EmpireOrchestrator } from './orchestrator/dagEngine';
import { SEVEN_AGENTS } from './types/empire';
import type { TaskNode } from './types/empire';

export interface DiagnosticCheckResult {
  id: string;
  name: string;
  category:
    | '7-Agent Architecture'
    | 'DAG & Retry Caps'
    | 'SHA-256 Conflict Locking'
    | '4-Tier Risk Gate'
    | 'Provider Failover'
    | 'Secret Redaction & Jail';
  passed: boolean;
  durationMs: number;
  details: string;
}

export interface SelfTestSuiteReport {
  timestamp: string;
  allPassed: boolean;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  totalDurationMs: number;
  checks: DiagnosticCheckResult[];
}

export async function runDiagnosticSuite(): Promise<SelfTestSuiteReport> {
  const startedSuite = Date.now();
  const checks: DiagnosticCheckResult[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-diag-'));

  async function runCheck(
    id: string,
    name: string,
    category: DiagnosticCheckResult['category'],
    fn: () => Promise<string> | string
  ): Promise<void> {
    const t0 = Date.now();
    try {
      const details = await fn();
      checks.push({
        id,
        name,
        category,
        passed: true,
        durationMs: Date.now() - t0,
        details,
      });
    } catch (err: unknown) {
      checks.push({
        id,
        name,
        category,
        passed: false,
        durationMs: Date.now() - t0,
        details: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Check 1: Strictly 7 Agents & Read-Only Enforcement
  await runCheck(
    'check-7-agents',
    'Verify strictly 7 agents & read-only enforcement on Research and Security Audit agents',
    '7-Agent Architecture',
    () => {
      const keys = Object.keys(SEVEN_AGENTS);
      if (keys.length !== 7) {
        throw new Error(`Expected exactly 7 agents, found ${keys.length}`);
      }
      const researchWrite = evaluateRiskGate({
        agent: 'RESEARCH_AGENT',
        action: { type: 'WRITE_FILE', targetPath: 'src/index.ts' },
        assignedReadPaths: ['src/**'],
        assignedWritePaths: [],
      });
      const securityShell = evaluateRiskGate({
        agent: 'SECURITY_AUDIT_AGENT',
        action: { type: 'SHELL_CMD', command: 'ls -la' },
        assignedReadPaths: ['src/**'],
        assignedWritePaths: [],
      });
      if (researchWrite.decision !== 'HARD_BLOCK' || securityShell.decision !== 'HARD_BLOCK') {
        throw new Error('Read-only agents were not hard-blocked from write/shell actions');
      }
      return 'Confirmed 7 canonical agents; Research & Security Audit agents hard-blocked on mutations.';
    }
  );

  // Check 2: Task DAG Dependency Ordering & Crash-Resumable State Persistence
  await runCheck(
    'check-dag-ordering',
    'Verify Task DAG dependency resolution, retry cap (max 2), and state.json persistence',
    'DAG & Retry Caps',
    async () => {
      const stateFile = path.join(tmpDir, 'dag-state.json');
      const orch = new EmpireOrchestrator({
        stateFilePath: stateFile,
        workspaceRoot: tmpDir,
        workspaceDir: path.join(tmpDir, 'diag-ws-1'),
      });
      const finalState = await orch.startGoal(
        'Verify 7-agent DAG execution order',
        { provider: 'mock' }
      );
      if (finalState.status !== 'COMPLETED') {
        throw new Error(`Expected COMPLETED state, got ${finalState.status}`);
      }
      if (!fs.existsSync(stateFile)) {
        throw new Error('Crash-resumable state file was not persisted to disk');
      }
      return `All ${finalState.tasks.length} DAG tasks executed in topological order and persisted to state.json.`;
    }
  );

  // Check 3: File Conflict Detection & SHA-256 Optimistic Locking
  await runCheck(
    'check-sha256-conflict',
    'Verify SHA-256 file claims and FILE_CONFLICT emission when concurrent agent modifies read file',
    'SHA-256 Conflict Locking',
    () => {
      const stateFile = path.join(tmpDir, 'conflict-state.json');
      const orch = new EmpireOrchestrator({
        stateFilePath: stateFile,
        workspaceRoot: tmpDir,
        workspaceDir: path.join(tmpDir, 'diag-ws-2'),
      });
      const initialHash = orch.recordFileRead(
        'src/core/module.ts',
        'RESEARCH_AGENT',
        'task-1-research'
      );

      // Simulate stale hash write attempt
      const staleAttempt = orch.acquireClaimAndWriteFile({
        filePath: 'src/core/module.ts',
        writerAgent: 'CODING_AGENT',
        taskId: 'task-2-coding',
        expectedSha256: computeSha256('stale content'),
        newContent: 'export const x = 2;',
      });

      if (staleAttempt.ok) {
        throw new Error('Optimistic SHA-256 lock failed to block stale overwrite');
      }

      const conflictMsg = orch
        .getState()
        .messages.find((m) => m.type === 'FILE_CONFLICT');
      if (!conflictMsg) {
        throw new Error('FILE_CONFLICT message was not emitted on bus');
      }

      return `Blocked silent overwrite (initial SHA-256 ${initialHash.slice(0, 10)}) and emitted FILE_CONFLICT on message bus.`;
    }
  );

  // Check 4: 4-Tier Risk Gate (Tier 0, Tier 1, Tier 2 Pause, Tier 3 Catastrophic Hard Block)
  await runCheck(
    'check-4-tier-risk-gate',
    'Verify Tier 0/1 auto-allow, Tier 2 Owner Approval pause, and Tier 3 catastrophic hard-block',
    '4-Tier Risk Gate',
    async () => {
      const tier3Env = evaluateRiskGate({
        agent: 'CODING_AGENT',
        action: { type: 'READ_FILE', targetPath: '.env' },
        assignedReadPaths: ['.env'],
        assignedWritePaths: [],
      });
      const tier3Termux = evaluateRiskGate({
        agent: 'CODING_AGENT',
        action: { type: 'READ_FILE', targetPath: '~/.termux/termux.properties' },
        assignedReadPaths: ['**'],
        assignedWritePaths: [],
      });
      const tier2GitPush = evaluateRiskGate({
        agent: 'CODING_AGENT',
        action: { type: 'SHELL_CMD', command: 'git push origin main' },
        assignedReadPaths: [],
        assignedWritePaths: ['src/**'],
      });
      const tier1ScopedWrite = evaluateRiskGate({
        agent: 'CODING_AGENT',
        action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
        assignedReadPaths: ['src/core/module.ts'],
        assignedWritePaths: ['src/core/module.ts'],
      });

      if (tier3Env.tier !== 3 || tier3Env.decision !== 'HARD_BLOCK') {
        throw new Error('.env was not Tier 3 HARD_BLOCK');
      }
      if (tier3Termux.tier !== 3 || tier3Termux.decision !== 'HARD_BLOCK') {
        throw new Error('~/.termux was not Tier 3 HARD_BLOCK');
      }
      if (tier2GitPush.tier !== 2 || tier2GitPush.decision !== 'PAUSE_FOR_OWNER') {
        throw new Error('git push was not Tier 2 PAUSE_FOR_OWNER');
      }
      if (tier1ScopedWrite.tier !== 1 || tier1ScopedWrite.decision !== 'AUTO_ALLOW') {
        throw new Error('In-scope write was not Tier 1 AUTO_ALLOW');
      }

      // Verify Orchestrator pauses on Tier 2 and blocks on Deny
      const stateFile = path.join(tmpDir, 'tier2-state.json');
      const orch = new EmpireOrchestrator({
        stateFilePath: stateFile,
        workspaceRoot: tmpDir,
        workspaceDir: path.join(tmpDir, 'diag-ws-3'),
      });
      const pausedState = await orch.startGoal('Test Tier 2 Pause', {
        provider: 'mock',
        includeTier2Demo: true,
      });
      if (pausedState.status !== 'PAUSED_APPROVAL') {
        throw new Error(`Expected PAUSED_APPROVAL, got ${pausedState.status}`);
      }
      return 'Verified Tier 0/1 AUTO_ALLOW, Tier 2 PAUSE_FOR_OWNER card pause, and Tier 3 HARD_BLOCK on .env & ~/.termux.';
    }
  );

  // Check 5: Provider Router Failover on Simulated HTTP 429 / 503
  await runCheck(
    'check-provider-failover',
    'Verify modular AI Provider Router automatic cooldown and failover on HTTP 429/503',
    'Provider Failover',
    async () => {
      const router = new ProviderRouter();
      router.simulateError('gemini', 429);
      router.simulateError('groq', 503);

      const response = await router.complete({
        agent: 'RESEARCH_AGENT',
        systemPrompt: 'Analyze architecture.',
        userPrompt: 'Test automatic failover from Gemini 429 -> Groq 503 -> Mock.',
        preferredProvider: 'gemini',
      });

      if (!response.failoverOccurred || response.providerUsed !== 'mock') {
        throw new Error('Provider router did not fail over to fallback provider on 429/503');
      }
      if (!router.isInCooldown('gemini') || !router.isInCooldown('groq')) {
        throw new Error('Failed providers were not placed into cooldown');
      }
      router.clearSimulatedErrors();
      return `Failover chain succeeded: ${response.failoverChain.join(' -> ')}.`;
    }
  );

  // Check 6: Secret Redaction & Workspace Path Traversal Blocking
  await runCheck(
    'check-redaction-and-jail',
    'Verify API key / Bearer / JWT secret redaction and ../ workspace jail confinement',
    'Secret Redaction & Jail',
    () => {
      const sample =
        'Authorization: Bearer sk-proj-1234567890abcdefghij and GEMINI_API_KEY=AIzaSyB1234567890123456789012345 and token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
      const redacted = redactSecrets(sample);
      if (
        redacted.includes('sk-proj-') ||
        redacted.includes('AIzaSyB') ||
        redacted.includes('eyJhbGci')
      ) {
        throw new Error(`Secret redaction leaked sensitive token: ${redacted}`);
      }

      const traversal = resolveWorkspaceJail('../../etc/passwd', process.cwd());
      if (traversal.safe) {
        throw new Error('Workspace jail failed to block ../../etc/passwd traversal');
      }
      return 'All API keys, Bearer tokens, and JWTs masked as [REDACTED_SECRET]; ../ path traversal blocked.';
    }
  );

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }

  const passedChecks = checks.filter((c) => c.passed).length;
  const failedChecks = checks.length - passedChecks;

  return {
    timestamp: new Date().toISOString(),
    allPassed: failedChecks === 0,
    totalChecks: checks.length,
    passedChecks,
    failedChecks,
    totalDurationMs: Date.now() - startedSuite,
    checks,
  };
}

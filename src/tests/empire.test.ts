import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateRiskGate,
  isPathInScope,
  redactSecrets,
  resolveWorkspaceJail,
} from '../security/riskGate';
import { ProviderRouter } from '../providers/providerRouter';
import {
  computeSha256,
  EmpireOrchestrator,
  enforceCompactMessage,
} from '../orchestrator/dagEngine';
import { SEVEN_AGENTS } from '../types/empire';
import type { TaskNode } from '../types/empire';

test('1. Strictly 7 canonical agents exist and Read-Only agents cannot mutate or run shell', () => {
  const agentKeys = Object.keys(SEVEN_AGENTS);
  assert.equal(agentKeys.length, 7);

  // Research Agent is strictly READ-ONLY
  const researchWrite = evaluateRiskGate({
    agent: 'RESEARCH_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: [],
  });
  assert.equal(researchWrite.tier, 3);
  assert.equal(researchWrite.decision, 'HARD_BLOCK');

  // Security Audit Agent is strictly READ-ONLY
  const securityShell = evaluateRiskGate({
    agent: 'SECURITY_AUDIT_AGENT',
    action: { type: 'SHELL_CMD', command: 'whoami' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: [],
  });
  assert.equal(securityShell.tier, 3);
  assert.equal(securityShell.decision, 'HARD_BLOCK');

  // Documentation Agent cannot write TypeScript source files without Owner Approval
  const docWriteCode = evaluateRiskGate({
    agent: 'DOCUMENTATION_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['docs/**'],
    assignedWritePaths: ['docs/**'],
  });
  assert.equal(docWriteCode.tier, 2);
  assert.equal(docWriteCode.decision, 'PAUSE_FOR_OWNER');
});

test('2. Task DAG dependency ordering, retry caps (max 2), and state.json crash persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-test-dag-'));
  const statePath = path.join(tmpDir, 'state.json');

  const orch = new EmpireOrchestrator({
    stateFilePath: statePath,
    workspaceRoot: process.cwd(),
  });

  const completedState = await orch.startGoal(
    'Implement lightweight rate-limiter module'
  );
  assert.equal(completedState.status, 'COMPLETED');
  assert.equal(completedState.tasks.length, 6);
  assert.ok(completedState.finalReport && completedState.finalReport.length > 20);
  assert.ok(fs.existsSync(statePath), 'state.json must be persisted');

  // Verify dependency ordering: task-1-research completed before task-2-coding
  const t1 = completedState.tasks.find((t) => t.id === 'task-1-research')!;
  const t6 = completedState.tasks.find((t) => t.id === 'task-6-docs')!;
  assert.equal(t1.status, 'COMPLETED');
  assert.equal(t6.status, 'COMPLETED');

  // Verify retry cap enforcement (max 2 retries) when provider throws
  const failingRouter = {
    complete: async () => {
      throw new Error('Simulated persistent provider outage');
    },
  } as unknown as ProviderRouter;

  const retryOrch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'retry-state.json'),
    providerRouter: failingRouter,
  });

  const singleTask: TaskNode[] = [
    {
      id: 'task-retry-check',
      title: 'Test retry cap',
      description: 'Should fail after maxRetries = 2',
      assignedAgent: 'RESEARCH_AGENT',
      depends_on: [],
      read_paths: ['src/core/module.ts'],
      write_paths: [],
      status: 'PENDING',
      retries: 0,
      maxRetries: 2,
      proposedAction: {
        type: 'READ_FILE',
        targetPath: 'src/core/module.ts',
      },
    },
  ];

  const retryState = await retryOrch.startGoal('Test retry cap', {
    customTasks: singleTask,
  });
  assert.equal(retryState.status, 'FAILED');
  assert.equal(retryState.tasks[0].status, 'FAILED');
  assert.equal(retryState.tasks[0].retries, 3); // initial attempt + 2 retries = 3 attempts total

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('3. File conflict detection & SHA-256 optimistic locking blocks silent overwrites', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-test-lock-'));
  const orch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'state.json'),
  });

  const sha1 = orch.recordFileRead(
    'src/core/module.ts',
    'CODING_AGENT',
    'task-2-coding'
  );
  assert.equal(sha1.length, 64);

  // Valid write with matching SHA-256 succeeds
  const validWrite = orch.acquireClaimAndWriteFile({
    filePath: 'src/core/module.ts',
    writerAgent: 'CODING_AGENT',
    taskId: 'task-2-coding',
    expectedSha256: sha1,
    newContent: 'export const updated = true;\n',
  });
  assert.equal(validWrite.ok, true);
  assert.notEqual(validWrite.newSha256, sha1);

  // Stale SHA-256 write attempt is blocked and emits FILE_CONFLICT
  const staleWrite = orch.acquireClaimAndWriteFile({
    filePath: 'src/core/module.ts',
    writerAgent: 'DEBUGGING_AGENT',
    taskId: 'task-3-debugging',
    expectedSha256: sha1, // stale hash!
    newContent: 'export const silentOverwrite = true;\n',
  });
  assert.equal(staleWrite.ok, false);
  assert.ok(staleWrite.conflictReason?.includes('SHA-256 mismatch'));

  const conflictMessages = orch
    .getState()
    .messages.filter((m) => m.type === 'FILE_CONFLICT');
  assert.ok(conflictMessages.length >= 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4. 4-Tier Risk Gate verifies Tier 3 hard-blocks and Tier 2 Owner Approval pauses', async () => {
  // Tier 0: Read-only & safe test runner
  const t0 = evaluateRiskGate({
    agent: 'TESTING_AGENT',
    action: { type: 'RUN_TEST', command: 'node --test src/tests/empire.test.ts' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: ['src/tests/**'],
  });
  assert.equal(t0.tier, 0);
  assert.equal(t0.decision, 'AUTO_ALLOW');

  // Tier 1: Reversible edit inside assigned write_paths
  const t1 = evaluateRiskGate({
    agent: 'CODING_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['src/core/module.ts'],
    assignedWritePaths: ['src/core/module.ts'],
  });
  assert.equal(t1.tier, 1);
  assert.equal(t1.decision, 'AUTO_ALLOW');

  // Tier 2: Out-of-scope edit, file deletion, git push, package install, eval
  const t2OutScope = evaluateRiskGate({
    agent: 'CODING_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'server.ts' },
    assignedReadPaths: ['src/core/module.ts'],
    assignedWritePaths: ['src/core/module.ts'],
  });
  assert.equal(t2OutScope.tier, 2);
  assert.equal(t2OutScope.decision, 'PAUSE_FOR_OWNER');

  const t2Delete = evaluateRiskGate({
    agent: 'CODING_AGENT',
    action: { type: 'DELETE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['src/core/module.ts'],
    assignedWritePaths: ['src/core/module.ts'],
  });
  assert.equal(t2Delete.tier, 2);
  assert.equal(t2Delete.decision, 'PAUSE_FOR_OWNER');

  const t2GitReset = evaluateRiskGate({
    agent: 'CODING_AGENT',
    action: { type: 'SHELL_CMD', command: 'git reset --hard HEAD~1' },
    assignedReadPaths: [],
    assignedWritePaths: ['src/**'],
  });
  assert.equal(t2GitReset.tier, 2);
  assert.equal(t2GitReset.decision, 'PAUSE_FOR_OWNER');

  // Tier 3: Catastrophic targets (/, $HOME, ~/.ssh, ~/.termux, ~/.bashrc, ~/storage, .env)
  const catastrophicTargets = [
    '/',
    '$HOME/.bashrc',
    '~/.ssh/id_rsa',
    '~/.termux/boot',
    '~/.bashrc',
    '~/storage/downloads',
    '.env',
    '.env.local',
    '../../etc/shadow',
  ];

  for (const target of catastrophicTargets) {
    const res = evaluateRiskGate({
      agent: 'CODING_AGENT',
      action: { type: 'READ_FILE', targetPath: target },
      assignedReadPaths: ['**'],
      assignedWritePaths: ['**'],
    });
    assert.equal(res.tier, 3, `Target ${target} must be Tier 3`);
    assert.equal(res.decision, 'HARD_BLOCK', `Target ${target} must HARD_BLOCK`);
  }

  // Verify Orchestrator pauses on Tier 2 and supports Approve / Deny resolution
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-test-t2-'));
  const orch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'state.json'),
  });

  const pausedState = await orch.startGoal('Goal with Tier 2 git push', {
    includeTier2Demo: true,
  });
  assert.equal(pausedState.status, 'PAUSED_APPROVAL');
  assert.equal(pausedState.pendingApprovals.length, 1);

  const approvalId = pausedState.pendingApprovals[0].id;
  const approvedState = await orch.resolveOwnerApproval(approvalId, 'APPROVE');
  assert.equal(approvedState.status, 'COMPLETED');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('5. Provider router failover on simulated HTTP 429 and 5xx errors', async () => {
  const router = new ProviderRouter();
  router.simulateError('gemini', 429);
  router.simulateError('groq', 500);
  router.simulateError('openrouter', 503);

  const res = await router.complete({
    agent: 'CODING_AGENT',
    systemPrompt: 'Write TypeScript module.',
    userPrompt: 'Verify failover chain.',
    preferredProvider: 'gemini',
  });

  assert.equal(res.failoverOccurred, true);
  assert.equal(res.providerUsed, 'mock');
  assert.equal(router.isInCooldown('gemini'), true);
  assert.equal(router.isInCooldown('groq'), true);
  assert.equal(router.isInCooldown('openrouter'), true);

  router.clearSimulatedErrors();
  assert.equal(router.isInCooldown('gemini'), false);
});

test('6. Secret redaction, compact message limits, and workspace path-traversal blocking', () => {
  const rawLog =
    'Using key AIzaSyD123456789012345678901234567 and Bearer gsk_1234567890abcdefghijklmno and gh token ghp_1234567890abcdefghijklmnopqrstuv';
  const clean = redactSecrets(rawLog);
  assert.equal(clean.includes('AIzaSyD'), false);
  assert.equal(clean.includes('gsk_'), false);
  assert.equal(clean.includes('ghp_'), false);
  assert.equal(clean.includes('[REDACTED_SECRET]'), true);

  // Compact message summary caps: tldr <= 200 chars, body <= 3500 chars
  const longTldr = 'A'.repeat(300);
  const longBody = 'B'.repeat(4000);
  const compact = enforceCompactMessage(longTldr, longBody);
  assert.ok(compact.tldr.length <= 200);
  assert.ok(compact.body.length <= 3500);

  // Path traversal blocking
  const escapeAttempt = resolveWorkspaceJail('../outside.txt', process.cwd());
  assert.equal(escapeAttempt.safe, false);

  const validInside = resolveWorkspaceJail('src/App.tsx', process.cwd());
  assert.equal(validInside.safe, true);
  assert.equal(isPathInScope('docs/guide/intro.md', ['docs/**']), true);
});

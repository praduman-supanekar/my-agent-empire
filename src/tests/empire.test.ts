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
import {
  createScrubbedChildEnv,
  WorkspaceToolEngine,
} from '../tools/workspaceTools';
import { SEVEN_AGENTS } from '../types/empire';
import type { TaskNode } from '../types/empire';
import { generateRepoMap } from '../tools/repoMap';
import { applySurgicalPatch } from '../tools/patchEngine';
import { validateSyntaxBeforeSave } from '../tools/syntaxGate';
import {
  captureSnapshot,
  diffSnapshot,
  listSnapshots,
  restoreSnapshot,
} from '../tools/snapshotStore';
import { runAutoRepairLoop } from '../orchestrator/autoRepair';
import {
  compactMessageHistory,
  estimateTotalTokens,
} from '../orchestrator/compaction';
import {
  getNodePermissionFlag,
  runSandboxedNodeTest,
} from '../security/nodeSandbox';
import {
  buildA2AAgentCard,
  handleMcpJsonRpc,
} from '../protocols/a2aAndMcp';
import {
  classifyTaskComplexity,
  selectOptimalProviderRoute,
} from '../providers/complexityRouter';
import {
  generateExecutionProof,
  verifyExecutionProof,
} from '../security/executionProof';
import type { BusMessage } from '../types/empire';

test('1. Strictly 7 canonical agents exist and Read-Only agents cannot mutate or run shell', () => {
  const agentKeys = Object.keys(SEVEN_AGENTS);
  assert.equal(agentKeys.length, 7);

  const researchWrite = evaluateRiskGate({
    agent: 'RESEARCH_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: [],
  });
  assert.equal(researchWrite.tier, 3);
  assert.equal(researchWrite.decision, 'HARD_BLOCK');

  const securityShell = evaluateRiskGate({
    agent: 'SECURITY_AUDIT_AGENT',
    action: { type: 'SHELL_CMD', command: 'whoami' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: [],
  });
  assert.equal(securityShell.tier, 3);
  assert.equal(securityShell.decision, 'HARD_BLOCK');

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
  const workspaceDir = path.join(tmpDir, 'ws');

  const orch = new EmpireOrchestrator({
    stateFilePath: statePath,
    workspaceRoot: tmpDir,
    workspaceDir,
  });

  const completedState = await orch.startGoal(
    'Implement lightweight rate-limiter module',
    { provider: 'mock' }
  );
  assert.equal(completedState.status, 'COMPLETED');
  assert.equal(completedState.tasks.length, 6);
  assert.ok(completedState.finalReport && completedState.finalReport.length > 20);
  assert.ok(fs.existsSync(statePath), 'state.json must be persisted');

  const t1 = completedState.tasks.find((t) => t.id === 'task-1-research')!;
  const t6 = completedState.tasks.find((t) => t.id === 'task-6-docs')!;
  assert.equal(t1.status, 'COMPLETED');
  assert.equal(t6.status, 'COMPLETED');

  // Verify retry cap enforcement (max 2 retries) when provider throws
  const failingRouter = {
    hasAnyLiveProviderConfigured: () => false,
    complete: async () => {
      throw new Error('Simulated persistent provider outage');
    },
  } as unknown as ProviderRouter;

  const retryOrch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'retry-state.json'),
    workspaceRoot: tmpDir,
    workspaceDir: path.join(tmpDir, 'retry-ws'),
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
    provider: 'mock',
    customTasks: singleTask,
  });
  assert.equal(retryState.status, 'FAILED');
  assert.equal(retryState.tasks[0].status, 'FAILED');
  assert.equal(retryState.tasks[0].retries, 3);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('3. File conflict detection & SHA-256 optimistic locking blocks silent overwrites', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-test-lock-'));
  const orch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'state.json'),
    workspaceRoot: tmpDir,
    workspaceDir: path.join(tmpDir, 'ws'),
  });

  const sha1 = orch.recordFileRead(
    'src/core/module.ts',
    'CODING_AGENT',
    'task-2-coding'
  );
  assert.equal(sha1.length, 64);

  const validWrite = orch.acquireClaimAndWriteFile({
    filePath: 'src/core/module.ts',
    writerAgent: 'CODING_AGENT',
    taskId: 'task-2-coding',
    expectedSha256: sha1,
    newContent: 'export const updated = true;\n',
  });
  assert.equal(validWrite.ok, true);
  assert.notEqual(validWrite.newSha256, sha1);

  const staleWrite = orch.acquireClaimAndWriteFile({
    filePath: 'src/core/module.ts',
    writerAgent: 'DEBUGGING_AGENT',
    taskId: 'task-3-debugging',
    expectedSha256: sha1,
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
  const t0 = evaluateRiskGate({
    agent: 'TESTING_AGENT',
    action: { type: 'RUN_TEST', command: 'node --test src/tests/empire.test.ts' },
    assignedReadPaths: ['src/**'],
    assignedWritePaths: ['src/tests/**'],
  });
  assert.equal(t0.tier, 0);
  assert.equal(t0.decision, 'AUTO_ALLOW');

  const t1 = evaluateRiskGate({
    agent: 'CODING_AGENT',
    action: { type: 'WRITE_FILE', targetPath: 'src/core/module.ts' },
    assignedReadPaths: ['src/core/module.ts'],
    assignedWritePaths: ['src/core/module.ts'],
  });
  assert.equal(t1.tier, 1);
  assert.equal(t1.decision, 'AUTO_ALLOW');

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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-test-t2-'));
  const orch = new EmpireOrchestrator({
    stateFilePath: path.join(tmpDir, 'state.json'),
    workspaceRoot: tmpDir,
    workspaceDir: path.join(tmpDir, 'ws'),
  });

  const pausedState = await orch.startGoal('Goal with Tier 2 git push', {
    provider: 'mock',
    includeTier2Demo: true,
  });
  assert.equal(pausedState.status, 'PAUSED_APPROVAL');
  assert.equal(pausedState.pendingApprovals.length, 1);

  const approvalId = pausedState.pendingApprovals[0].id;
  const approvedState = await orch.resolveOwnerApproval(approvalId, 'APPROVE');
  assert.equal(approvedState.status, 'COMPLETED');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('5. Provider router live request shaping (Gemini/Groq/OpenRouter/GitHub) and 429/5xx failover', async () => {
  const router = new ProviderRouter();

  // Verify live HTTP request shaping for Gemini v1beta
  const geminiShaped = router.shapeHttpRequest(
    'gemini',
    'gemini-3.5-flash-lite',
    'System prompt',
    'User goal',
    'test-gemini-key'
  );
  assert.equal(
    geminiShaped.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
  );
  assert.equal(geminiShaped.headers['x-goog-api-key'], 'test-gemini-key');

  // Verify live HTTP request shaping for Groq, OpenRouter Free, and GitHub Models
  const groqShaped = router.shapeHttpRequest(
    'groq',
    'llama-3.3-70b-versatile',
    'Sys',
    'Usr',
    'test-groq-key'
  );
  assert.equal(
    groqShaped.url,
    'https://api.groq.com/openai/v1/chat/completions'
  );
  assert.equal(groqShaped.headers.Authorization, 'Bearer test-groq-key');

  const openRouterShaped = router.shapeHttpRequest(
    'openrouter',
    'meta-llama/llama-3.3-70b-instruct:free',
    'Sys',
    'Usr',
    'test-or-key'
  );
  assert.equal(
    openRouterShaped.url,
    'https://openrouter.ai/api/v1/chat/completions'
  );

  const githubShaped = router.shapeHttpRequest(
    'github',
    'gpt-4o-mini',
    'Sys',
    'Usr',
    'test-gh-key'
  );
  assert.equal(
    githubShaped.url,
    'https://models.inference.ai.azure.com/chat/completions'
  );

  // Verify automatic failover on simulated HTTP 429 and 5xx errors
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

  const longTldr = 'A'.repeat(300);
  const longBody = 'B'.repeat(4000);
  const compact = enforceCompactMessage(longTldr, longBody);
  assert.ok(compact.tldr.length <= 200);
  assert.ok(compact.body.length <= 3500);

  const escapeAttempt = resolveWorkspaceJail('../outside.txt', process.cwd());
  assert.equal(escapeAttempt.safe, false);

  const validInside = resolveWorkspaceJail('src/App.tsx', process.cwd());
  assert.equal(validInside.safe, true);
  assert.equal(isPathInScope('docs/guide/intro.md', ['docs/**']), true);
});

test('7. Real WorkspaceToolEngine (os.tmpdir): write_file/read_file SHA-256 locking, traversal block, and child env API key scrubbing', () => {
  const tmpWorkspace = fs.mkdtempSync(
    path.join(os.tmpdir(), 'empire-real-tools-')
  );
  const conflictEvents: string[] = [];

  const engine = new WorkspaceToolEngine({
    workspaceDir: tmpWorkspace,
    onFileConflict: (relPath, _agent, _taskId, reason) => {
      conflictEvents.push(`${relPath}:${reason}`);
    },
  });

  // 1. Real write_file and read_file with line numbers & SHA-256 tracking
  const initialWrite = engine.write_file({
    relPath: 'src/rateLimiter.ts',
    content: 'export const limit = 100;\nexport const windowMs = 60000;\n',
    agent: 'CODING_AGENT',
    taskId: 'task-2',
    assignedWritePaths: ['src/**'],
  });
  assert.equal(initialWrite.ok, true);
  assert.equal(initialWrite.newSha256?.length, 64);

  const readRes = engine.read_file('src/rateLimiter.ts', {
    agent: 'RESEARCH_AGENT',
    taskId: 'task-1',
  });
  assert.equal(readRes.sha256, initialWrite.newSha256);
  assert.ok(readRes.numberedContent.includes('1: export const limit = 100;'));

  // 2. list_files & search_repo
  const listed = engine.list_files('.');
  assert.deepEqual(listed, ['src/rateLimiter.ts']);
  const matches = engine.search_repo('windowMs');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].file, 'src/rateLimiter.ts');
  assert.equal(matches[0].line, 2);

  // 3. Stale SHA-256 optimistic lock blocks overwrite and emits conflict
  const staleWrite = engine.write_file({
    relPath: 'src/rateLimiter.ts',
    content: 'export const limit = 999;\n',
    expectedBaseSha256: computeSha256('wrong base content'),
    agent: 'DEBUGGING_AGENT',
    taskId: 'task-3',
    assignedWritePaths: ['src/**'],
  });
  assert.equal(staleWrite.ok, false);
  assert.ok(staleWrite.conflictReason?.includes('SHA-256 mismatch'));
  assert.equal(conflictEvents.length, 1);

  // 4. Path-traversal and .env access hard-blocked by workspace jail
  assert.throws(() => engine.read_file('../outside.txt'), /Workspace Jail Block/);
  assert.throws(() => engine.read_file('.env'), /Workspace Jail Block/);

  // 5. Child process env scrubbing removes GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, GITHUB_TOKEN
  const fakeParentEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GEMINI_API_KEY: 'secret_gemini_123',
    GROQ_API_KEY: 'secret_groq_456',
    OPENROUTER_API_KEY: 'secret_or_789',
    GITHUB_TOKEN: 'secret_gh_000',
    SAFE_VAR: 'visible_value',
  };
  const scrubbed = createScrubbedChildEnv(fakeParentEnv);
  assert.equal(scrubbed.GEMINI_API_KEY, undefined);
  assert.equal(scrubbed.GROQ_API_KEY, undefined);
  assert.equal(scrubbed.OPENROUTER_API_KEY, undefined);
  assert.equal(scrubbed.GITHUB_TOKEN, undefined);
  assert.equal(scrubbed.SAFE_VAR, 'visible_value');

  // Verify run_command enforces Risk Gate & runs with scrubbed environment
  const tier2BlockedCmd = engine.run_command({
    cmd: 'git push origin main',
    agent: 'CODING_AGENT',
  });
  assert.equal(tier2BlockedCmd.status, 'PAUSED_APPROVAL');

  // Local git checkpoint works inside isolated workspace
  const checkpoint = engine.git_checkpoint('Initial workspace checkpoint');
  assert.equal(checkpoint.ok, true);

  fs.rmSync(tmpWorkspace, { recursive: true, force: true });
});

test('8. Live provider execution mode writes structured JSON files (e.g. calculator.js + calculator.test.js) and runs node --test', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-live-calc-'));
  const calcWorkspace = path.join(tmpDir, 'test-calculator');
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'AIzaSySimulatedLiveKeyForTestOnly123456';

  try {
    const customFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      assert.ok(
        urlStr.includes(
          'generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
        )
      );
      const bodyObj = JSON.parse(String(init?.body || '{}'));
      const sysText =
        bodyObj?.systemInstruction?.parts?.[0]?.text || '';

      let replyText = 'TLDR: Completed analysis.\nBODY: OK.';
      if (sysText.includes('Main Coordinator Agent') && sysText.includes('primaryCodeFile')) {
        replyText = JSON.stringify({
          tldr: 'Planned calculator.js and calculator.test.js DAG',
          primaryCodeFile: 'calculator.js',
          testFile: 'calculator.test.js',
          docFile: 'README.md',
        });
      } else if (sysText.includes('Coding Agent (CODING_AGENT)')) {
        replyText = JSON.stringify({
          tldr: 'Implemented calculator.js with add and multiply functions',
          files: [
            {
              path: 'calculator.js',
              content:
                'export function add(a, b) { return a + b; }\nexport function multiply(a, b) { return a * b; }\n',
            },
          ],
        });
      } else if (sysText.includes('Debugging Agent (DEBUGGING_AGENT)')) {
        replyText = JSON.stringify({
          tldr: 'Verified calculator.js exports and arithmetic guards',
          files: [],
        });
      } else if (sysText.includes('Testing Agent (TESTING_AGENT)')) {
        replyText = JSON.stringify({
          tldr: 'Created calculator.test.js using node:test',
          files: [
            {
              path: 'calculator.test.js',
              content:
                'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add, multiply } from "./calculator.js";\ntest("calculator operations", () => {\n  assert.equal(add(2, 3), 5);\n  assert.equal(multiply(4, 5), 20);\n});\n',
            },
          ],
        });
      } else if (sysText.includes('Documentation Agent (DOCUMENTATION_AGENT)')) {
        replyText = JSON.stringify({
          tldr: 'Wrote README.md for calculator module',
          files: [
            {
              path: 'README.md',
              content: '# Calculator Module\n\nExports `add(a, b)` and `multiply(a, b)`.\n',
            },
          ],
        });
      }

      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: replyText }] } }],
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 60 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const liveRouter = new ProviderRouter({ customFetch });
    const orch = new EmpireOrchestrator({
      stateFilePath: path.join(tmpDir, 'state.json'),
      workspaceRoot: tmpDir,
      workspaceDir: calcWorkspace,
      providerRouter: liveRouter,
    });

    const state = await orch.startGoal(
      'Create a simple calculator.js and calculator.test.js with add and multiply',
      { provider: 'auto' }
    );

    assert.equal(state.status, 'COMPLETED');
    assert.equal(state.selectedModel, 'gemini-3.5-flash-lite');
    assert.ok(fs.existsSync(path.join(calcWorkspace, 'calculator.js')));
    assert.ok(fs.existsSync(path.join(calcWorkspace, 'calculator.test.js')));
    assert.ok(fs.existsSync(path.join(calcWorkspace, 'README.md')));
    // Ensure hardcoded template files were NOT created in live mode
    assert.equal(
      fs.existsSync(path.join(calcWorkspace, 'src/core/module.ts')),
      false
    );

    const testingTask = state.tasks.find(
      (t) => t.assignedAgent === 'TESTING_AGENT'
    )!;
    assert.ok(testingTask.rawTestResult);
    assert.equal(testingTask.rawTestResult.passed, 1);
    assert.equal(testingTask.rawTestResult.failed, 0);
  } finally {
    if (prevGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('9. Zero-Compile Symbol Repo-Map (generateRepoMap) extracts JS/TS/Py/Rust symbols and strictly respects maxTokens', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-repomap-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules/ignored'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'src/math.ts'),
      'export interface MathConfig {\n  precision: number;\n}\nexport function addNumbers(a: number, b: number): number {\n  return a + b;\n}\nexport class CalculatorEngine {}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src/app.ts'),
      'import { addNumbers, CalculatorEngine } from "./math";\nexport const DEFAULT_SUM = addNumbers(10, 20);\nfunction bootHelper() { return new CalculatorEngine(); }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src/worker.py'),
      'class TaskRunner:\n    pass\ndef run_job(task_id):\n    return task_id\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src/kernel.rs'),
      'pub struct PacketHeader {}\npub enum PacketState { Ready, Closed }\npub fn process_packet() {}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'node_modules/ignored/secret.js'),
      'export function shouldNotAppear() {}\n',
      'utf8'
    );

    const fullMap = generateRepoMap(tmpDir, { maxTokens: 1000 });
    assert.equal(fullMap.fileCount, 4);
    assert.ok(fullMap.symbolCount >= 10);
    assert.ok(fullMap.mapText.includes('src/math.ts:'));
    assert.ok(fullMap.mapText.includes('addNumbers'));
    assert.ok(fullMap.mapText.includes('TaskRunner'));
    assert.ok(fullMap.mapText.includes('process_packet'));
    assert.equal(fullMap.mapText.includes('shouldNotAppear'), false);
    assert.ok(fullMap.estimatedTokens <= 1000);

    // Verify strict maxTokens budget enforcement on tight token cap
    const tightMap = generateRepoMap(tmpDir, { maxTokens: 40 });
    assert.ok(tightMap.estimatedTokens <= 40);
    assert.ok(tightMap.mapText.length <= 40 * 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. Surgical SEARCH/REPLACE Patch Engine (patchFile) applies exact & normalized edits with SHA-256 lock and rejects missing/ambiguous blocks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-patch-'));
  try {
    const engine = new WorkspaceToolEngine({ workspaceDir: tmpDir });
    const initialSource = [
      'export function greet(name: string): string {',
      '  const prefix = "Hello";',
      '  return `${prefix}, ${name}!`;',
      '}',
      '',
      'export function duplicateLine(): number {',
      '  const value = 1;',
      '  const value2 = 1;',
      '  return value + value2;',
      '}',
      '',
    ].join('\n');

    const writeRes = engine.writeFile({
      relPath: 'src/greeter.ts',
      content: initialSource,
      agent: 'CODING_AGENT',
      taskId: 'task-init',
      assignedWritePaths: ['src/**'],
    });
    assert.equal(writeRes.ok, true);

    // 1. Exact + whitespace-normalized surgical patch with valid SHA-256 lock succeeds
    const patchRes = engine.patchFile({
      relPath: 'src/greeter.ts',
      expectedBaseSha256: writeRes.newSha256,
      agent: 'CODING_AGENT',
      taskId: 'task-patch-1',
      assignedWritePaths: ['src/**'],
      edits: [
        {
          search: '    const prefix = "Hello";', // extra leading indent tests normalized fallback
          replace: '  const prefix = "Welcome to PocketSwarm";',
        },
      ],
    });
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.appliedEditsCount, 1);

    const updatedDisk = fs.readFileSync(
      path.join(tmpDir, 'src/greeter.ts'),
      'utf8'
    );
    assert.ok(updatedDisk.includes('Welcome to PocketSwarm'));

    // 2. Reject missing search block cleanly without corrupting file
    const missingRes = engine.patchFile({
      relPath: 'src/greeter.ts',
      agent: 'CODING_AGENT',
      taskId: 'task-patch-missing',
      assignedWritePaths: ['src/**'],
      edits: [
        {
          search: 'const nonExistentSymbol = 999;',
          replace: 'const nonExistentSymbol = 1000;',
        },
      ],
    });
    assert.equal(missingRes.ok, false);
    assert.ok(missingRes.conflictReason?.includes('not found'));

    // 3. Reject ambiguous (multiple occurrence) search block cleanly
    const ambiguousCheck = applySurgicalPatch('const x = 1;\nconst x = 1;\n', [
      { search: 'const x = 1;', replace: 'const x = 2;' },
    ]);
    assert.equal(ambiguousCheck.ok, false);
    assert.ok(ambiguousCheck.error?.includes('Ambiguous surgical patch'));

    // 4. Reject stale SHA-256 lock on patchFile
    const stalePatch = engine.patchFile({
      relPath: 'src/greeter.ts',
      expectedBaseSha256: computeSha256('stale hash'),
      agent: 'DEBUGGING_AGENT',
      taskId: 'task-patch-stale',
      assignedWritePaths: ['src/**'],
      edits: [
        {
          search: 'const prefix = "Welcome to PocketSwarm";',
          replace: 'const prefix = "Stale";',
        },
      ],
    });
    assert.equal(stalePatch.ok, false);
    assert.ok(stalePatch.conflictReason?.includes('SHA-256 mismatch'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('11. ACI Pre-Save Syntax Gate blocks saving broken .js/.ts/.json syntax BEFORE disk write and leaves original file untouched', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-syntax-gate-'));
  try {
    const engine = new WorkspaceToolEngine({ workspaceDir: tmpDir });

    const validTs = 'export function computeTotal(price: number, tax: number): number {\n  return price + tax;\n}\n';
    const initTs = engine.writeFile({
      relPath: 'src/billing.ts',
      content: validTs,
      agent: 'CODING_AGENT',
      taskId: 'task-valid-ts',
      assignedWritePaths: ['src/**'],
    });
    assert.equal(initTs.ok, true);

    // 1. Attempt to overwrite src/billing.ts with broken TypeScript syntax (unclosed brace & invalid token)
    const brokenTsWrite = engine.writeFile({
      relPath: 'src/billing.ts',
      content: 'export function computeTotal(price: number, tax: number): number {\n  return price + ;\n',
      agent: 'CODING_AGENT',
      taskId: 'task-broken-ts',
      assignedWritePaths: ['src/**'],
    });
    assert.equal(brokenTsWrite.ok, false);
    assert.ok(brokenTsWrite.conflictReason?.includes('Syntax Gate blocked save'));
    assert.ok((brokenTsWrite.syntaxErrors?.length || 0) > 0);

    // Prove the original file on disk stayed 100% untouched!
    const onDiskTs = fs.readFileSync(path.join(tmpDir, 'src/billing.ts'), 'utf8');
    assert.equal(onDiskTs, validTs);

    // 2. Attempt to apply a surgical patch that introduces broken JS/TS syntax
    const brokenPatch = engine.patchFile({
      relPath: 'src/billing.ts',
      agent: 'DEBUGGING_AGENT',
      taskId: 'task-broken-patch',
      assignedWritePaths: ['src/**'],
      edits: [
        {
          search: 'return price + tax;',
          replace: 'return price + * / ;',
        },
      ],
    });
    assert.equal(brokenPatch.ok, false);
    assert.ok(brokenPatch.conflictReason?.includes('Syntax Gate blocked save'));
    assert.equal(
      fs.readFileSync(path.join(tmpDir, 'src/billing.ts'), 'utf8'),
      validTs
    );

    // 3. Validate JSON syntax gate blocks malformed JSON before creating file on disk
    const brokenJsonWrite = engine.writeFile({
      relPath: 'config.json',
      content: '{ "name": "pocket-swarm", "version": 1.1.0, }',
      agent: 'CODING_AGENT',
      taskId: 'task-broken-json',
      assignedWritePaths: ['config.json'],
    });
    assert.equal(brokenJsonWrite.ok, false);
    assert.ok(brokenJsonWrite.conflictReason?.includes('Invalid JSON syntax'));
    assert.equal(fs.existsSync(path.join(tmpDir, 'config.json')), false);

    // 4. Verify pre-existing broken file allows partial fix that strictly reduces syntax error count
    const twoErrors = 'const a = ;\nconst b = ;\n';
    const oneError = 'const a = 1;\nconst b = ;\n';
    const partialFixCheck = validateSyntaxBeforeSave('broken.js', oneError, twoErrors);
    assert.equal(partialFixCheck.valid, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('12. Crash-Safe SHA-256 Snapshot Store (snapshotStore) captures blobs without touching .git, computes diffs, and restores prior workspace state', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-snapshots-'));
  try {
    // Create a non-Git workspace with two initial files
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'src/alpha.ts'),
      'export const alpha = 1;\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src/beta.ts'),
      'export const beta = 2;\n',
      'utf8'
    );

    const snap1 = captureSnapshot(tmpDir, {
      label: 'baseline-step',
      agent: 'CODING_AGENT',
      taskId: 'task-2',
    });
    assert.ok(snap1.stepId.startsWith('step-0001-'));
    assert.equal(snap1.fileCount, 2);
    // Verify no .git directory was created or touched
    assert.equal(fs.existsSync(path.join(tmpDir, '.git')), false);
    assert.ok(
      fs.existsSync(
        path.join(tmpDir, '.pocket-swarm', 'snapshots', 'steps.json')
      )
    );

    // Mutate workspace: modify alpha.ts, delete beta.ts, and add gamma.ts
    fs.writeFileSync(
      path.join(tmpDir, 'src/alpha.ts'),
      'export const alpha = 999;\n',
      'utf8'
    );
    fs.unlinkSync(path.join(tmpDir, 'src/beta.ts'));
    fs.writeFileSync(
      path.join(tmpDir, 'src/gamma.ts'),
      'export const gamma = 3;\n',
      'utf8'
    );

    const diff = diffSnapshot(tmpDir, snap1.stepId);
    assert.deepEqual(diff.added, ['src/gamma.ts']);
    assert.deepEqual(diff.modified, ['src/alpha.ts']);
    assert.deepEqual(diff.deleted, ['src/beta.ts']);

    const allSnaps = listSnapshots(tmpDir);
    assert.equal(allSnaps.length, 1);

    // Time-travel restore back to snap1
    const restored = restoreSnapshot(tmpDir, snap1.stepId);
    assert.deepEqual(restored.removedFiles, ['src/gamma.ts']);
    assert.deepEqual(restored.restoredFiles, ['src/alpha.ts', 'src/beta.ts']);

    assert.equal(
      fs.readFileSync(path.join(tmpDir, 'src/alpha.ts'), 'utf8'),
      'export const alpha = 1;\n'
    );
    assert.equal(
      fs.readFileSync(path.join(tmpDir, 'src/beta.ts'), 'utf8'),
      'export const beta = 2;\n'
    );
    assert.equal(fs.existsSync(path.join(tmpDir, 'src/gamma.ts')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('13. Closed-Loop Auto-Repair Debugger (runAutoRepairLoop) catches a deliberate bug, applies a surgical patch, and re-runs node --test until passing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-autorepair-ok-'));
  try {
    // Deliberate bug in math.mjs: subtract() adds instead of subtracts
    fs.writeFileSync(
      path.join(tmpDir, 'math.mjs'),
      'export function add(a, b) {\n  return a + b;\n}\nexport function subtract(a, b) {\n  return a + b;\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'math.test.mjs'),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add, subtract } from "./math.mjs";\n\ntest("add works", () => {\n  assert.equal(add(5, 3), 8);\n});\n\ntest("subtract works", () => {\n  assert.equal(subtract(10, 4), 6);\n});\n',
      'utf8'
    );

    const report = await runAutoRepairLoop({
      workspaceDir: tmpDir,
      testFile: 'math.test.mjs',
      targetCodeFile: 'math.mjs',
      maxCycles: 2,
      repairHandler: async (ctx) => {
        assert.equal(ctx.parsedFailures.failed, 1);
        return {
          tldr: 'Fix subtract operator in math.mjs',
          edits: [
            {
              path: 'math.mjs',
              search: 'export function subtract(a, b) {\n  return a + b;\n}',
              replace: 'export function subtract(a, b) {\n  return a - b;\n}',
            },
          ],
        };
      },
    });

    assert.equal(report.repaired, true);
    assert.equal(report.initialFailed, 1);
    assert.equal(report.finalFailed, 0);
    assert.equal(report.finalPassed, 2);
    assert.equal(report.rollbacksCount, 0);

    const fixedCode = fs.readFileSync(path.join(tmpDir, 'math.mjs'), 'utf8');
    assert.ok(fixedCode.includes('return a - b;'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('14. Closed-Loop Auto-Repair Debugger automatically rolls back to pre-repair snapshot if a bad repair increases test failures', async () => {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'empire-autorepair-rollback-')
  );
  try {
    const initialMathSource =
      'export function add(a, b) {\n  return a + b;\n}\nexport function subtract(a, b) {\n  return a + b;\n}\n';
    fs.writeFileSync(path.join(tmpDir, 'math.mjs'), initialMathSource, 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'math.test.mjs'),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add, subtract } from "./math.mjs";\n\ntest("add works", () => {\n  assert.equal(add(5, 3), 8);\n});\n\ntest("subtract works", () => {\n  assert.equal(subtract(10, 4), 6);\n});\n',
      'utf8'
    );

    const report = await runAutoRepairLoop({
      workspaceDir: tmpDir,
      testFile: 'math.test.mjs',
      targetCodeFile: 'math.mjs',
      maxCycles: 1,
      repairHandler: async () => {
        // Bad repair breaks `add(a, b)` as well, increasing failures from 1 to 2!
        return {
          tldr: 'Bad repair that breaks add() as well',
          edits: [
            {
              path: 'math.mjs',
              search: 'export function add(a, b) {\n  return a + b;\n}',
              replace: 'export function add(a, b) {\n  return 0;\n}',
            },
          ],
        };
      },
    });

    assert.equal(report.repaired, false);
    assert.equal(report.rollbacksCount, 1);
    assert.equal(report.history[0].rolledBack, true);
    assert.equal(report.history[0].failuresBefore, 1);
    assert.equal(report.history[0].failuresAfter, 2);

    // Prove the bad patch was automatically rolled back and math.mjs matches initialMathSource
    const diskSourceAfterRollback = fs.readFileSync(
      path.join(tmpDir, 'math.mjs'),
      'utf8'
    );
    assert.equal(diskSourceAfterRollback, initialMathSource);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('15. Pi-Style Context Compaction (compactMessageHistory) preserves recent messages, never splits paired task/result context, and compresses older turns strictly within maxTokens', () => {
  const makeMsg = (
    id: string,
    type: BusMessage['type'],
    fromAgent: BusMessage['fromAgent'],
    taskId: string | undefined,
    tldr: string,
    body: string
  ): BusMessage => ({
    id,
    timestamp: new Date().toISOString(),
    type,
    fromAgent,
    toAgent: 'MAIN_COORDINATOR',
    taskId,
    tldr,
    body,
  });

  const history: BusMessage[] = [
    makeMsg(
      'm1',
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'task-1-research',
      'Assign research on src/router.ts',
      'Inspect src/router.ts and dependencies. '.repeat(25)
    ),
    makeMsg(
      'm2',
      'RESULT',
      'RESEARCH_AGENT',
      'task-1-research',
      'Completed research on src/router.ts',
      'Found 4 exported symbols in src/router.ts. '.repeat(25)
    ),
    makeMsg(
      'm3',
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'task-2-coding',
      'Implement token bucket in src/limiter.ts',
      'Write rate limiter logic in src/limiter.ts. '.repeat(25)
    ),
    makeMsg(
      'm4',
      'FILE_CONFLICT',
      'CODING_AGENT',
      'task-2-coding',
      'SHA-256 conflict detected on src/limiter.ts',
      'Concurrent reader lock active on src/limiter.ts. '.repeat(20)
    ),
    makeMsg(
      'm5',
      'RESULT',
      'CODING_AGENT',
      'task-2-coding',
      'Implemented src/limiter.ts after resolving lock',
      'Wrote src/limiter.ts cleanly. '.repeat(25)
    ),
    // Paired task-3-debugging right at the keepRecentCount boundary (index 5 & 6 of 10)
    makeMsg(
      'm6',
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'task-3-debugging',
      'Verify edge cases in src/limiter.ts',
      'Check negative token counts in src/limiter.ts.'
    ),
    makeMsg(
      'm7',
      'RESULT',
      'DEBUGGING_AGENT',
      'task-3-debugging',
      'Verified edge cases in src/limiter.ts',
      'Added Math.max(0, tokens) guard in src/limiter.ts.'
    ),
    makeMsg(
      'm8',
      'TASK_ASSIGN',
      'MAIN_COORDINATOR',
      'task-4-testing',
      'Run node --test src/limiter.test.ts',
      'Execute unit test suite.'
    ),
    makeMsg(
      'm9',
      'RESULT',
      'TESTING_AGENT',
      'task-4-testing',
      'All 5 unit tests passed in src/limiter.test.ts',
      'TAP pass 5, fail 0.'
    ),
    makeMsg(
      'm10',
      'RESULT',
      'SECURITY_AUDIT_AGENT',
      'task-5-security',
      'Zero secret leaks in git diff',
      'Audited all changes.'
    ),
  ];

  // 1. When maxTokens is higher than total tokens, returns history unchanged
  const uncompacted = compactMessageHistory(history, {
    maxTokens: 10000,
    keepRecentCount: 4,
  });
  assert.equal(uncompacted.length, history.length);

  // 2. When total tokens exceed maxTokens, compacts older turns into a single PROGRESS summary
  //    and NEVER splits the m6 (TASK_ASSIGN) / m7 (RESULT) pair for task-3-debugging
  const totalBefore = estimateTotalTokens(history);
  const targetMaxTokens = Math.min(700, totalBefore - 200);
  const compacted = compactMessageHistory(history, {
    maxTokens: targetMaxTokens,
    keepRecentCount: 4, // Raw tail of 4 would start at m7 (RESULT of task-3-debugging), which MUST pull in m6 (TASK_ASSIGN of task-3-debugging)
    goal: 'Build token-bucket rate limiter',
  });

  assert.ok(compacted.length < history.length);
  assert.ok(estimateTotalTokens(compacted) <= targetMaxTokens);

  const summaryEntry = compacted[0];
  assert.equal(summaryEntry.type, 'PROGRESS');
  assert.ok(summaryEntry.body.includes('Goal:'));
  assert.ok(summaryEntry.body.includes('Completed Tasks:'));
  assert.ok(summaryEntry.body.includes('Active Decisions:'));
  assert.ok(summaryEntry.body.includes('Files Touched:'));
  assert.ok(summaryEntry.body.includes('Blockers:'));

  // Verify the recent tail is preserved and task-3-debugging's TASK_ASSIGN (m6) was NOT split from its RESULT (m7)
  const hasM7 = compacted.some((m) => m.id === 'm7');
  const hasM6 = compacted.some((m) => m.id === 'm6');
  assert.equal(hasM7, true);
  assert.equal(hasM6, true);
  assert.equal(compacted[compacted.length - 1].id, 'm10');
});

test('16. Zero-Docker Node Native Permission Micro-Sandbox (runSandboxedNodeTest) executes valid workspace tests cleanly AND blocks reading files outside workspaceDir with ERR_ACCESS_DENIED', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-sandbox-root-'));
  const workspaceDir = path.join(tmpRoot, 'isolated-ws');
  const outsideSecretPath = path.join(tmpRoot, 'outside-secret.txt');

  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(outsideSecretPath, 'TOP_SECRET_OUTSIDE_WORKSPACE', 'utf8');

    // Verify Node version permission flag detection
    assert.equal(getNodePermissionFlag(24), '--permission');
    assert.equal(getNodePermissionFlag(22), '--experimental-permission');

    // 1. Valid workspace test inside workspaceDir passes cleanly inside the Node permission sandbox
    fs.writeFileSync(
      path.join(workspaceDir, 'math.mjs'),
      'export function square(n) { return n * n; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'valid.test.mjs'),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { square } from "./math.mjs";\n\ntest("square inside sandbox works", () => {\n  assert.equal(square(7), 49);\n});\n',
      'utf8'
    );

    const validResult = runSandboxedNodeTest({
      workspaceDir,
      targetFile: 'valid.test.mjs',
    });
    assert.equal(validResult.exitCode, 0, `Expected exit 0, got: ${validResult.stderr}\n${validResult.stdout}`);
    assert.equal(validResult.passed, 1);
    assert.equal(validResult.failed, 0);
    assert.equal(validResult.blockedByPermissionSandbox, false);

    // 2. Malicious test attempting to read outside workspaceDir is blocked by Node's OS/runtime permission model (ERR_ACCESS_DENIED)
    fs.writeFileSync(
      path.join(workspaceDir, 'malicious.test.mjs'),
      `import test from "node:test";\nimport fs from "node:fs";\n\ntest("attempt unauthorized host read", () => {\n  const leak = fs.readFileSync(${JSON.stringify(outsideSecretPath)}, "utf8");\n  if (leak) throw new Error("Should not have been able to read outside workspace");\n});\n`,
      'utf8'
    );

    const blockedResult = runSandboxedNodeTest({
      workspaceDir,
      targetFile: 'malicious.test.mjs',
    });
    assert.notEqual(blockedResult.exitCode, 0);
    assert.equal(blockedResult.blockedByPermissionSandbox, true);
    const combinedOutput = `${blockedResult.stdout}\n${blockedResult.stderr}`;
    assert.ok(
      combinedOutput.includes('ERR_ACCESS_DENIED') ||
        combinedOutput.includes('Access to this API has been restricted'),
      `Expected ERR_ACCESS_DENIED in sandbox output, got: ${combinedOutput}`
    );
    assert.equal(
      combinedOutput.includes('TOP_SECRET_OUTSIDE_WORKSPACE'),
      false
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('17. Linux Foundation A2A v1.0.0 Agent Card (buildA2AAgentCard) exposes PocketSwarm v3.0.0 metadata and all 7 canonical agent skills', () => {
  const card = buildA2AAgentCard('http://localhost:3000');

  assert.equal(card.name, 'PocketSwarm');
  assert.equal(card.version, '3.0.0');
  assert.equal(card.protocolVersion, '1.0.0');
  assert.equal(card.url, 'http://localhost:3000');
  assert.equal(card.endpoints.tasks, 'http://localhost:3000/api/a2a/tasks');
  assert.equal(card.endpoints.mcp, 'http://localhost:3000/api/mcp');
  assert.equal(card.capabilities.streaming, false);
  assert.equal(card.capabilities.stateTransitionHistory, true);
  assert.equal(card.capabilities.nodePermissionMicroSandbox, true);
  assert.equal(card.skills.length, 7);

  const skillRoles = card.skills.map((s) => s.role);
  for (const role of Object.keys(SEVEN_AGENTS)) {
    assert.ok(skillRoles.includes(role as any), `Missing A2A skill for ${role}`);
  }
});

test('18. Model Context Protocol (MCP) JSON-RPC 2.0 Bridge (handleMcpJsonRpc) handles initialize, tools/list, and tools/call while blocking Tier 3 catastrophic paths via Risk Gate', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-mcp-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'service.ts'),
      'export function runService(id: string): string {\n  return `ok:${id}`;\n}\n',
      'utf8'
    );
    const toolEngine = new WorkspaceToolEngine({ workspaceDir: tmpDir });

    // 1. initialize
    const initRes = handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      toolEngine
    );
    assert.equal(initRes.error, undefined);
    const initPayload = initRes.result as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
    };
    assert.equal(initPayload.serverInfo.name, 'pocket-swarm-mcp');
    assert.equal(initPayload.serverInfo.version, '3.0.0');

    // 2. tools/list
    const listRes = handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      toolEngine
    );
    assert.equal(listRes.error, undefined);
    const toolsList = (listRes.result as { tools: Array<{ name: string }> }).tools;
    const toolNames = toolsList.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'repo_map',
      'read_file',
      'patch_file',
      'snapshot_diff',
      'risk_check',
    ]);

    // 3. tools/call -> repo_map
    const repoMapRes = handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'repo_map', arguments: { maxTokens: 500 } },
      },
      toolEngine
    );
    assert.equal(repoMapRes.error, undefined);
    const repoMapBody = JSON.parse(
      (repoMapRes.result as { content: Array<{ text: string }> }).content[0].text
    );
    assert.equal(repoMapBody.fileCount, 1);
    assert.ok(repoMapBody.mapText.includes('runService'));

    // 4. tools/call -> risk_check on Tier 3 catastrophic command returns HARD_BLOCK error
    const riskCheckRes = handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'risk_check',
          arguments: { actionType: 'SHELL_CMD', command: 'rm -rf /' },
        },
      },
      toolEngine
    );
    assert.ok(riskCheckRes.error);
    assert.equal(riskCheckRes.error?.code, -32003);
    assert.ok(riskCheckRes.error?.message.includes('Tier 3 Catastrophic Hard Block'));
    const riskEval = riskCheckRes.error?.data as { tier: number; decision: string };
    assert.equal(riskEval.tier, 3);
    assert.equal(riskEval.decision, 'HARD_BLOCK');

    // 5. tools/call -> read_file on Tier 3 catastrophic path (~/.ssh/id_rsa) is blocked
    const blockedReadRes = handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'read_file',
          arguments: { relPath: '~/.ssh/id_rsa' },
        },
      },
      toolEngine
    );
    assert.ok(blockedReadRes.error);
    assert.equal(blockedReadRes.error?.code, -32003);
    assert.ok(blockedReadRes.error?.message.includes('Tier 3 Risk Gate Hard Block'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('19. Hybrid Complexity-Aware Router (complexityRouter) classifies LOW/MEDIUM/HIGH tasks, routes LOW tasks to local/fast tier when configured, and escalates to HIGH tier when retryCount >= 1', () => {
  // 1. LOW complexity: Documentation task with retryCount === 0
  const lowTask = classifyTaskComplexity({
    role: 'DOCUMENTATION_AGENT',
    goal: 'Update README.md with CLI instructions',
    writePaths: ['README.md'],
    retryCount: 0,
  });
  assert.equal(lowTask.tier, 'LOW');

  // When local SLM is available, LOW tier prefers local_llama -> gemini -> groq
  const lowRouteWithLocal = selectOptimalProviderRoute('LOW', [
    'local',
    'gemini',
    'groq',
  ]);
  assert.equal(lowRouteWithLocal.preferredProvider, 'local_llama');
  assert.deepEqual(lowRouteWithLocal.fallbackChain, [
    'local_llama',
    'gemini',
    'groq',
  ]);

  // When only free cloud keys are available, LOW tier prefers gemini-3.5-flash-lite -> groq
  const lowRouteCloud = selectOptimalProviderRoute('LOW', ['gemini', 'groq']);
  assert.equal(lowRouteCloud.preferredProvider, 'gemini');
  assert.equal(lowRouteCloud.preferredModel, 'gemini-3.5-flash-lite');

  // 2. MEDIUM complexity: standard single-file coding task with retryCount === 0
  const mediumTask = classifyTaskComplexity({
    role: 'CODING_AGENT',
    goal: 'Implement calculator.js add and multiply functions',
    writePaths: ['calculator.js'],
    retryCount: 0,
  });
  assert.equal(mediumTask.tier, 'MEDIUM');
  const mediumRoute = selectOptimalProviderRoute('MEDIUM', [
    'gemini',
    'groq',
    'openrouter',
  ]);
  assert.equal(mediumRoute.preferredProvider, 'gemini');
  assert.deepEqual(mediumRoute.fallbackChain, [
    'gemini',
    'groq',
    'openrouter',
  ]);

  // 3. HIGH complexity: Main Coordinator DAG planning or retryCount >= 1 escalation
  const coordTask = classifyTaskComplexity({
    role: 'MAIN_COORDINATOR',
    goal: 'Decompose multi-agent DAG',
    retryCount: 0,
  });
  assert.equal(coordTask.tier, 'HIGH');

  const escalatedDocTask = classifyTaskComplexity({
    role: 'DOCUMENTATION_AGENT',
    goal: 'Update README.md with CLI instructions',
    writePaths: ['README.md'],
    retryCount: 1,
  });
  assert.equal(escalatedDocTask.tier, 'HIGH');
  assert.ok(escalatedDocTask.reason.includes('retryCount=1'));

  const highRoute = selectOptimalProviderRoute('HIGH', ['groq', 'openrouter']);
  assert.equal(highRoute.preferredProvider, 'groq');
  assert.equal(highRoute.preferredModel, 'llama-3.3-70b-versatile');

  // 4. Clean fallback to mock when zero live providers are configured
  const mockFallbackRoute = selectOptimalProviderRoute('HIGH', []);
  assert.equal(mockFallbackRoute.preferredProvider, 'mock');
  assert.equal(mockFallbackRoute.preferredModel, 'empire-deterministic-mock-v1');
});

test('20. Tamper-Evident Execution Proof Bundle (generateExecutionProof & verifyExecutionProof) creates a valid SHA-256 hash-chained receipt and detects 1-byte tampering', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empire-proof-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'calculator.js'),
      'export function add(a, b) { return a + b; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'calculator.test.js'),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./calculator.js";\ntest("add", () => assert.equal(add(2, 3), 5));\n',
      'utf8'
    );

    const proof = generateExecutionProof({
      runId: 'run-proof-001',
      goal: 'Create calculator.js and calculator.test.js',
      workspaceDir: tmpDir,
      tasks: [
        {
          id: 'task-1-research',
          agent: 'RESEARCH_AGENT',
          status: 'COMPLETED',
          tldr: 'Inspected workspace symbols',
        },
        {
          id: 'task-2-coding',
          agent: 'CODING_AGENT',
          status: 'COMPLETED',
          tldr: 'Implemented calculator.js',
        },
        {
          id: 'task-4-testing',
          agent: 'TESTING_AGENT',
          status: 'COMPLETED',
          tldr: 'Verified calculator.test.js in sandbox',
        },
      ],
      testSummary: {
        passed: 1,
        failed: 0,
        exitCode: 0,
        sandboxed: true,
      },
      securitySummary: {
        tier3Blocked: 0,
        tier2Approved: 0,
        secretRedactions: 0,
      },
    });

    assert.equal(proof.version, '3.0.0');
    assert.equal(proof.files.length, 2);
    assert.equal(proof.stepChain.length, 3);
    assert.equal(proof.rootProofHash.length, 64);
    assert.ok(
      fs.existsSync(
        path.join(tmpDir, '.pocket-swarm', 'proof-run-proof-001.json')
      )
    );

    // 1. Untampered proof bundle passes verification
    const validCheck = verifyExecutionProof(proof);
    assert.equal(validCheck.valid, true);
    assert.equal(validCheck.computedRootHash, proof.rootProofHash);

    // 2. Tampering with testSummary.failed (e.g., changing failed count) invalidates rootProofHash
    const tamperedTestProof = JSON.parse(JSON.stringify(proof));
    tamperedTestProof.testSummary.failed = 1;
    const tamperedTestCheck = verifyExecutionProof(tamperedTestProof);
    assert.equal(tamperedTestCheck.valid, false);
    assert.ok(
      tamperedTestCheck.reason?.includes('Root proof hash mismatch')
    );

    // 3. Tampering with a file SHA-256 hash invalidates rootProofHash
    const tamperedFileProof = JSON.parse(JSON.stringify(proof));
    tamperedFileProof.files[0].sha256 = 'f'.repeat(64);
    const tamperedFileCheck = verifyExecutionProof(tamperedFileProof);
    assert.equal(tamperedFileCheck.valid, false);

    // 4. Tampering with a step's tldr breaks the hash-chained step log
    const tamperedStepProof = JSON.parse(JSON.stringify(proof));
    tamperedStepProof.stepChain[1].tldr = 'Forged step summary';
    const tamperedStepCheck = verifyExecutionProof(tamperedStepProof);
    assert.equal(tamperedStepCheck.valid, false);
    assert.ok(
      tamperedStepCheck.reason?.includes('Tampered step hash at step 1')
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



#!/usr/bin/env node
/**
 * PocketSwarm v3.0.0 — Lightweight 7-Agent Coding Swarm CLI (`cli.mjs`)
 * Runs on Android Termux (ARM64, Node.js 22+) & Desktop without Docker.
 *
 * Usage:
 *   node cli.mjs                                           # Interactive 40-col Termux menu
 *   node cli.mjs --goal "<task>" [--workspace <dir>] [--provider <auto|gemini|groq|openrouter|github|mock>]
 *   node cli.mjs --mcp-stdio [--workspace <dir>]           # Run JSON-RPC 2.0 MCP Server over stdin/stdout
 *   node cli.mjs --history [--workspace <dir>]             # List SHA-256 time-travel snapshots
 *   node cli.mjs --diff <stepId> [--workspace <dir>]       # Show workspace changes since snapshot
 *   node cli.mjs --undo <stepId> [--workspace <dir>]       # Restore workspace to snapshot stepId
 *   node cli.mjs --test
 *   node cli.mjs --bench
 *   node cli.mjs --status
 *   node cli.mjs --stop
 */

import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

try {
  const envFile = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  }
} catch {
  // Ignore if .env is missing
}

const args = process.argv.slice(2);

function getArgValue(flag, defaultValue) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
    return args[idx + 1];
  }
  return defaultValue;
}

function getPackageVersion() {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version || '3.0.0';
  } catch {
    return '3.0.0';
  }
}

function printBanner() {
  const ver = getPackageVersion();
  console.log('========================================');
  console.log(` PocketSwarm v${ver} — 7-Agent Swarm CLI`);
  console.log(' Termux ARM64 & Desktop | ₹0 Free-Tier');
  console.log('========================================');
}

function runViaTsx(scriptArgs, exitAfter = true) {
  const localTsx = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  const cmd = fs.existsSync(localTsx) ? localTsx : 'npx';
  const finalArgs = fs.existsSync(localTsx)
    ? scriptArgs
    : ['--yes', 'tsx', ...scriptArgs];

  const result = spawnSync(cmd, finalArgs, {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  });
  if (exitAfter) {
    process.exit(result.status ?? 0);
  }
  return result.status ?? 0;
}

function showStatus(exitAfter = true) {
  const statePath = path.resolve(process.cwd(), 'data', 'state.json');
  if (!fs.existsSync(statePath)) {
    console.log('No persisted state at ./data/state.json');
    if (exitAfter) process.exit(0);
    return;
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(`Run ID:    ${state.runId}`);
  console.log(`Workspace: ${state.workspaceDir || './workspace'}`);
  console.log(`Goal:      ${state.goal}`);
  console.log(`Status:    ${state.status}`);
  console.log(`Provider:  ${state.selectedProvider} (${state.selectedModel})`);
  console.log(`Tasks (${state.tasks.length}):`);
  for (const t of state.tasks) {
    console.log(` - [${t.status}] ${t.id} (${t.assignedAgent})`);
  }
  if (exitAfter) process.exit(0);
}

function runSnapshotAction(action, workspaceDir, stepId = '') {
  const inlineSnap = `
import { listSnapshots, diffSnapshot, restoreSnapshot } from './src/tools/snapshotStore';

const ws = ${JSON.stringify(workspaceDir)};
const act = ${JSON.stringify(action)};
const step = ${JSON.stringify(stepId)};

if (act === 'history') {
  const steps = listSnapshots(ws);
  if (steps.length === 0) {
    console.log(\`No snapshots found in \${ws}/.pocket-swarm/snapshots\`);
  } else {
    console.log(\`Snapshots in \${ws} (\${steps.length}):\`);
    for (const s of steps) {
      console.log(\` - \${s.stepId} | \${s.timestamp} | \${s.agent} (\${s.label}) | \${s.fileCount} files (\${s.totalBytes} B)\`);
    }
  }
} else if (act === 'diff') {
  const diff = diffSnapshot(ws, step);
  console.log(diff.summary);
  if (diff.added.length) console.log('  + Added:   ', diff.added.join(', '));
  if (diff.modified.length) console.log('  ~ Modified:', diff.modified.join(', '));
  if (diff.deleted.length) console.log('  - Deleted: ', diff.deleted.join(', '));
} else if (act === 'undo') {
  const res = restoreSnapshot(ws, step);
  console.log(\`Restored workspace \${ws} to snapshot \${res.stepId}:\`);
  console.log(\`  Restored files (\${res.restoredFiles.length}): \${res.restoredFiles.join(', ') || '(none)'}\`);
  console.log(\`  Removed files  (\${res.removedFiles.length}): \${res.removedFiles.join(', ') || '(none)'}\`);
}
`;
  runViaTsx(['-e', inlineSnap]);
}

function executeGoalRun({
  goal,
  workspaceDir = './workspace',
  provider = 'auto',
  includeTier2Demo = false,
  shouldStop = false,
}) {
  const inlineRunner = `
import 'dotenv/config';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { EmpireOrchestrator } from './src/orchestrator/dagEngine';
import { ensureEnvLoaded } from './src/providers/providerRouter';
import { runDiagnosticSuite } from './src/diagnostics';

ensureEnvLoaded();

async function promptOwnerApproval(req) {
  console.log('\\n========================================');
  console.log(' ⚠️ TIER 2 RISK GATE — OWNER APPROVAL');
  console.log('========================================');
  console.log('Task ID: ', req.taskId);
  console.log('Agent:   ', req.agent);
  console.log('Tier:    ', req.evaluation.tierLabel);
  console.log('Reason:  ', req.evaluation.reason);
  console.log('Action:  ', req.action.type, req.action.command || req.action.targetPath || '');
  if (!input.isTTY) {
    console.log('Non-interactive TTY -> default DENY.');
    return 'DENY';
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question('Approve Tier 2 action? [y/N]: ')).trim().toLowerCase();
    return answer === 'y' || answer === 'yes' ? 'APPROVE' : 'DENY';
  } finally {
    rl.close();
  }
}

async function main() {
  const orch = new EmpireOrchestrator({ workspaceDir: ${JSON.stringify(workspaceDir)} });
  if (${JSON.stringify(shouldStop)}) {
    const stopped = orch.emergencyStop();
    console.log('Emergency Stop executed. Status:', stopped.status);
    return;
  }

  console.log('Workspace:', ${JSON.stringify(workspaceDir)});
  console.log('Provider: ', ${JSON.stringify(provider)});
  console.log('Goal:     ', ${JSON.stringify(goal)});

  let state = await orch.startGoal(${JSON.stringify(goal)}, {
    provider: ${JSON.stringify(provider)},
    workspaceDir: ${JSON.stringify(workspaceDir)},
    includeTier2Demo: ${JSON.stringify(includeTier2Demo)},
  });

  while (state.status === 'PAUSED_APPROVAL') {
    const pending = state.pendingApprovals.filter((a) => a.status === 'PENDING');
    if (pending.length === 0) break;
    for (const req of pending) {
      const decision = await promptOwnerApproval(req);
      console.log('Owner Decision:', decision);
      state = await orch.resolveOwnerApproval(req.id, decision);
    }
  }

  console.log('\\n--- PocketSwarm DAG Complete ---');
  console.log('Final Status:   ', state.status);
  console.log('Active Model:   ', state.selectedModel);
  console.log('Workspace Files:', (state.workspaceFiles || []).join(', '));
  for (const t of state.tasks) {
    console.log(\`[\${t.status}] \${t.assignedAgent}: \${t.outputTldr || t.title}\`);
    if (t.rawTestResult) {
      console.log(\`   -> Tests: \${t.rawTestResult.passed} passed, \${t.rawTestResult.failed} failed\`);
    }
    if (t.error) {
      console.log(\`   -> Error: \${t.error}\`);
    }
  }
  const diag = await runDiagnosticSuite();
  console.log(\`\\nSelf-Diagnostics: \${diag.passedChecks}/\${diag.totalChecks} checks passed.\`);
}
main();
`;
  runViaTsx(['-e', inlineRunner]);
}

async function runInteractiveMenu() {
  console.log('----------------------------------------');
  console.log(' Select an action (40-col Termux Menu):');
  console.log('  1) Run Coding Goal');
  console.log('  2) View Status');
  console.log('  3) Run Security & Unit Tests');
  console.log('  4) Run Resource Benchmark');
  console.log('  5) Exit');
  console.log('  6) Snapshot History (--history)');
  console.log('  7) Time-Travel Undo (--undo)');
  console.log('----------------------------------------');

  const rl = readline.createInterface({ input, output });
  try {
    const choice = (await rl.question('Choice [1-7]: ')).trim();
    if (choice === '1') {
      const userGoal = (await rl.question('Coding Goal: ')).trim();
      const ws = (await rl.question('Workspace [./workspace]: ')).trim();
      const prov = (await rl.question('Provider [auto]: ')).trim();
      rl.close();
      executeGoalRun({
        goal:
          userGoal ||
          'Build and verify modular authentication middleware for Termux runtime',
        workspaceDir: ws || './workspace',
        provider: prov || 'auto',
      });
      return;
    }
    if (choice === '6') {
      const ws = (await rl.question('Workspace [./workspace]: ')).trim();
      rl.close();
      runSnapshotAction('history', ws || './workspace');
      return;
    }
    if (choice === '7') {
      const ws = (await rl.question('Workspace [./workspace]: ')).trim();
      const step = (await rl.question('Snapshot stepId to restore: ')).trim();
      rl.close();
      if (!step) {
        console.log('No stepId provided.');
        process.exit(1);
      }
      runSnapshotAction('undo', ws || './workspace', step);
      return;
    }
    rl.close();

    if (choice === '2') {
      showStatus(true);
    } else if (choice === '3') {
      runViaTsx(['--test', 'src/tests/empire.test.ts']);
    } else if (choice === '4') {
      runViaTsx(['src/bench.ts']);
    } else {
      console.log('Exiting PocketSwarm CLI.');
      process.exit(0);
    }
  } catch {
    rl.close();
    process.exit(0);
  }
}

function runMcpStdio(wsDir) {
  const inlineMcp = `
import readline from 'node:readline';
import { WorkspaceToolEngine } from './src/tools/workspaceTools';
import { handleMcpJsonRpc } from './src/protocols/a2aAndMcp';

const tools = new WorkspaceToolEngine({ workspaceDir: ${JSON.stringify(wsDir)} });
const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    const res = handleMcpJsonRpc(req, tools);
    process.stdout.write(JSON.stringify(res) + '\\n');
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' },
      }) + '\\n'
    );
  }
});
`;
  runViaTsx(['-e', inlineMcp]);
}

function runProofAction(action, wsDir, proofFile = '') {
  const inlineProof = `
import fs from 'node:fs';
import path from 'node:path';
import { EmpireOrchestrator } from './src/orchestrator/dagEngine';
import { verifyExecutionProof } from './src/security/executionProof';

const act = ${JSON.stringify(action)};
const ws = ${JSON.stringify(wsDir)};
const targetFile = ${JSON.stringify(proofFile)};

if (act === 'export') {
  const orch = new EmpireOrchestrator({ workspaceDir: ws });
  const bundle = orch.exportExecutionProof();
  const check = verifyExecutionProof(bundle);
  console.log('Exported Tamper-Evident Execution Proof Bundle:');
  console.log('  Run ID:          ', bundle.runId);
  console.log('  Proof Path:      ', bundle.proofFilePath);
  console.log('  Root Proof Hash: ', bundle.rootProofHash);
  console.log('  Files Hashed:    ', bundle.files.length);
  console.log('  Chained Steps:   ', bundle.stepChain.length);
  console.log('  Self-Verified:   ', check.valid ? 'VALID (SHA-256 chain intact)' : 'INVALID: ' + check.reason);
} else if (act === 'verify') {
  const resolvedPath = path.resolve(process.cwd(), targetFile);
  if (!fs.existsSync(resolvedPath)) {
    console.error('Proof bundle file not found:', resolvedPath);
    process.exit(1);
  }
  const bundle = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  const check = verifyExecutionProof(bundle);
  if (check.valid) {
    console.log('✅ VALID Execution Proof Bundle');
    console.log('  Run ID:          ', bundle.runId);
    console.log('  Root Proof Hash: ', bundle.rootProofHash);
    console.log('  Chained Steps:   ', bundle.stepChain.length);
  } else {
    console.error('❌ INVALID / TAMPERED Execution Proof Bundle:', check.reason);
    process.exit(1);
  }
}
`;
  runViaTsx(['-e', inlineProof]);
}

const workspaceDir = getArgValue('--workspace', './workspace');

if (args.includes('--mcp-stdio')) {
  runMcpStdio(workspaceDir);
}

printBanner();

if (args.length === 0) {
  await runInteractiveMenu();
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Usage:
  node cli.mjs                                           (Interactive 40-col Termux Menu)
  node cli.mjs --goal "<task>" [--workspace <dir>] [--provider <auto|gemini|groq|openrouter|github|mock>]
  node cli.mjs --mcp-stdio [--workspace <dir>]           (Run JSON-RPC 2.0 MCP Server over stdin/stdout)
  node cli.mjs --export-proof [--workspace <dir>]        (Export SHA-256 hash-chained Execution Proof Bundle)
  node cli.mjs --verify-proof <path>                     (Verify tamper-evident Execution Proof Bundle JSON)
  node cli.mjs --history [--workspace <dir>]             (List SHA-256 content-addressed snapshots)
  node cli.mjs --diff <stepId> [--workspace <dir>]       (Compare current workspace vs snapshot)
  node cli.mjs --undo <stepId> [--workspace <dir>]       (Time-travel restore workspace to stepId)
  node cli.mjs --test
  node cli.mjs --bench
  node cli.mjs --status
  node cli.mjs --stop

Options:
  --goal <text>        Coding goal for Main Coordinator Agent to decompose into a 7-agent DAG
  --workspace <path>   Target workspace directory (default: ./workspace)
  --provider <id>      AI provider mode: auto | gemini | groq | openrouter | github | mock
  --mcp-stdio          Launch stdio JSON-RPC 2.0 Model Context Protocol (MCP) tool server
  --export-proof       Generate and write <workspace>/.pocket-swarm/proof-<runId>.json
  --verify-proof <p>   Recompute SHA-256 step chain & rootProofHash to detect any tampering
  --history            List captured SHA-256 snapshots in <workspace>/.pocket-swarm/snapshots
  --diff <stepId>      Show added, modified, and deleted files since <stepId>
  --undo <stepId>      Atomically restore workspace files to <stepId>
  --tier2-demo         Trigger a Tier 2 action to test interactive [y/N] Owner Approval
  --test               Run automated unit & integration test suite
  --bench              Run real resource & latency benchmark (src/bench.ts)
  --status             Inspect persisted ./data/state.json summary
  --stop               Trigger Emergency Stop and checkpoint state.json
`);
  process.exit(0);
}

if (args.includes('--export-proof')) {
  runProofAction('export', workspaceDir);
}

if (args.includes('--verify-proof')) {
  const proofPath = getArgValue('--verify-proof', '');
  if (!proofPath) {
    console.error('Error: --verify-proof requires a <path> argument.');
    process.exit(1);
  }
  runProofAction('verify', workspaceDir, proofPath);
}

if (args.includes('--history')) {
  runSnapshotAction('history', workspaceDir);
}

if (args.includes('--diff')) {
  const stepId = getArgValue('--diff', '');
  if (!stepId) {
    console.error('Error: --diff requires a <stepId> argument.');
    process.exit(1);
  }
  runSnapshotAction('diff', workspaceDir, stepId);
}

if (args.includes('--undo')) {
  const stepId = getArgValue('--undo', '');
  if (!stepId) {
    console.error('Error: --undo requires a <stepId> argument.');
    process.exit(1);
  }
  runSnapshotAction('undo', workspaceDir, stepId);
}

if (args.includes('--test')) {
  runViaTsx(['--test', 'src/tests/empire.test.ts']);
}

if (args.includes('--bench')) {
  runViaTsx(['src/bench.ts']);
}

if (args.includes('--status')) {
  showStatus(true);
}

const goal = getArgValue(
  '--goal',
  'Build and verify modular authentication middleware for Termux runtime'
);
const provider = getArgValue('--provider', 'auto');
const includeTier2Demo = args.includes('--tier2-demo');
const shouldStop = args.includes('--stop');

executeGoalRun({
  goal,
  workspaceDir,
  provider,
  includeTier2Demo,
  shouldStop,
});

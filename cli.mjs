#!/usr/bin/env node
/**
 * PocketSwarm v1.0.0 — Lightweight 7-Agent Coding Swarm CLI (`cli.mjs`)
 * Runs on Android Termux (ARM64, Node.js 22+) & Desktop without Docker.
 *
 * Usage:
 *   node cli.mjs                                  # Interactive 40-col Termux menu
 *   node cli.mjs --goal "<task>" [--workspace <dir>] [--provider <auto|gemini|groq|openrouter|github|mock>]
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

// Support Node's built-in process.loadEnvFile with safe try/catch if .env exists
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

function printBanner() {
  console.log('========================================');
  console.log(' PocketSwarm v1.0.0 — 7-Agent Swarm CLI');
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
  console.log('----------------------------------------');

  const rl = readline.createInterface({ input, output });
  try {
    const choice = (await rl.question('Choice [1-5]: ')).trim();
    if (choice === '1') {
      const userGoal = (
        await rl.question('Coding Goal: ')
      ).trim();
      const ws = (
        await rl.question('Workspace [./workspace]: ')
      ).trim();
      const prov = (
        await rl.question('Provider [auto]: ')
      ).trim();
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

printBanner();

if (args.length === 0) {
  await runInteractiveMenu();
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Usage:
  node cli.mjs                                  (Interactive 40-col Termux Menu)
  node cli.mjs --goal "<task>" [--workspace <dir>] [--provider <auto|gemini|groq|openrouter|github|mock>] [--tier2-demo]
  node cli.mjs --test
  node cli.mjs --bench
  node cli.mjs --status
  node cli.mjs --stop

Options:
  --goal <text>        Coding goal for Main Coordinator Agent to decompose into a 7-agent DAG
  --workspace <path>   Target workspace directory (default: ./workspace)
  --provider <id>      AI provider mode: auto | gemini | groq | openrouter | github | mock
  --tier2-demo         Trigger a Tier 2 action to test interactive [y/N] Owner Approval
  --test               Run automated unit & integration test suite
  --bench              Run real resource & latency benchmark (src/bench.ts)
  --status             Inspect persisted ./data/state.json summary
  --stop               Trigger Emergency Stop and checkpoint state.json
`);
  process.exit(0);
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
const workspaceDir = getArgValue('--workspace', './workspace');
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

#!/usr/bin/env node
/**
 * MY AGENT EMPIRE — Lightweight Headless Termux CLI Entrypoint (`cli.mjs`)
 * Runs on Android Termux (ARM64, Node.js LTS) without opening a browser.
 *
 * Usage:
 *   node cli.mjs --goal "<task>" --workspace <path> --provider <auto|gemini|groq|openrouter|mock>
 *   node cli.mjs --test
 *   node cli.mjs --status
 *   node cli.mjs --stop
 */

import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Also support Node's built-in process.loadEnvFile with safe try/catch if .env exists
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
  console.log('==============================================================');
  console.log(' MY AGENT EMPIRE — 7-Agent Coding Orchestrator (Termux CLI)');
  console.log(' Real Workspace Coding Mode | Cost Target: ₹0 Free-Tier First');
  console.log('==============================================================');
}

function runViaTsx(scriptArgs) {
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
  process.exit(result.status ?? 0);
}

printBanner();

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Usage:
  node cli.mjs --goal "<task>" [--workspace <dir>] [--provider <auto|gemini|groq|openrouter|github|mock>] [--tier2-demo]
  node cli.mjs --test
  node cli.mjs --status
  node cli.mjs --stop

Options:
  --goal <text>        Coding goal for the Main Coordinator Agent to decompose into a 7-agent DAG
  --workspace <path>   Target workspace directory (default: ./workspace)
  --provider <id>      AI provider router mode: auto | gemini | groq | openrouter | github | mock (default: auto)
  --tier2-demo         Trigger a Tier 2 action to test interactive Termux [y/N] Owner Approval prompt
  --test               Run automated unit & integration test suite
  --status             Inspect persisted ./data/state.json summary
  --stop               Trigger Emergency Stop and checkpoint state.json
`);
  process.exit(0);
}

if (args.includes('--test')) {
  runViaTsx(['--test', 'src/tests/empire.test.ts']);
}

if (args.includes('--status')) {
  const statePath = path.resolve(process.cwd(), 'data', 'state.json');
  if (!fs.existsSync(statePath)) {
    console.log('No persisted state found at ./data/state.json yet.');
    process.exit(0);
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(`Run ID:     ${state.runId}`);
  console.log(`Workspace:  ${state.workspaceDir || './workspace'}`);
  console.log(`Goal:       ${state.goal}`);
  console.log(`Status:     ${state.status}`);
  console.log(`Provider:   ${state.selectedProvider} (${state.selectedModel})`);
  console.log(`Tasks (${state.tasks.length}):`);
  for (const t of state.tasks) {
    console.log(`  - [${t.status}] ${t.id} (${t.assignedAgent}): ${t.title}`);
  }
  process.exit(0);
}

const goal = getArgValue(
  '--goal',
  'Build and verify modular authentication middleware for Termux runtime'
);
const workspaceDir = getArgValue('--workspace', './workspace');
const provider = getArgValue('--provider', 'auto');
const includeTier2Demo = args.includes('--tier2-demo');
const shouldStop = args.includes('--stop');

const inlineRunner = `
import 'dotenv/config';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { EmpireOrchestrator } from './src/orchestrator/dagEngine';
import { ensureEnvLoaded } from './src/providers/providerRouter';
import { runDiagnosticSuite } from './src/diagnostics';

ensureEnvLoaded();

async function promptOwnerApproval(req) {
  console.log('\\n==============================================================');
  console.log(' ⚠️  TIER 2 RISK GATE — OWNER APPROVAL REQUIRED (Default: Deny)');
  console.log('==============================================================');
  console.log('Task ID:  ', req.taskId);
  console.log('Agent:    ', req.agent);
  console.log('Tier:     ', req.evaluation.tierLabel);
  console.log('Reason:   ', req.evaluation.reason);
  console.log('Action:   ', req.action.type, req.action.command || req.action.targetPath || '');
  if (!input.isTTY) {
    console.log('Non-interactive terminal detected -> defaulting to DENY.');
    return 'DENY';
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question('Approve this Tier 2 action? [y/N]: ')).trim().toLowerCase();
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

  console.log('Target Workspace:', ${JSON.stringify(workspaceDir)});
  console.log('Provider Mode:   ', ${JSON.stringify(provider)});
  console.log('Executing Goal:  ', ${JSON.stringify(goal)});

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

  console.log('\\n--- DAG Execution Complete ---');
  console.log('Final Status:   ', state.status);
  console.log('Active Model:   ', state.selectedModel);
  console.log('Workspace Files:', (state.workspaceFiles || []).join(', '));
  for (const t of state.tasks) {
    console.log(\`[\${t.status}] \${t.assignedAgent}: \${t.outputTldr || t.title}\`);
    if (t.rawTestResult) {
      console.log(\`   -> Test Result: \${t.rawTestResult.passed} passed, \${t.rawTestResult.failed} failed\`);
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

#!/usr/bin/env node
/**
 * MY AGENT EMPIRE — Lightweight Headless Termux CLI Entrypoint (`cli.mjs`)
 * Runs on Android Termux (ARM64, Node.js LTS) without opening a browser.
 *
 * Usage:
 *   node cli.mjs --test
 *   node cli.mjs --goal "Implement token bucket rate limiter"
 *   node cli.mjs --status
 *   node cli.mjs --stop
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function printBanner() {
  console.log('==============================================================');
  console.log(' MY AGENT EMPIRE — 7-Agent Coding Orchestrator (Termux CLI)');
  console.log(' Cost Target: ₹0 Free-Tier First | Storage: ./data/state.json');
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
  });
  process.exit(result.status ?? 0);
}

printBanner();

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Commands:
  node cli.mjs --goal "<your coding goal>"   Run 7-agent DAG headlessly using Mock/Free-tier router
  node cli.mjs --test                        Run automated unit & security test suite
  node cli.mjs --status                      Inspect persisted ./data/state.json summary
  node cli.mjs --stop                        Trigger Emergency Stop and checkpoint state.json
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
  console.log(`Goal:       ${state.goal}`);
  console.log(`Status:     ${state.status}`);
  console.log(`Provider:   ${state.selectedProvider} (${state.selectedModel})`);
  console.log(`Tasks (${state.tasks.length}):`);
  for (const t of state.tasks) {
    console.log(`  - [${t.status}] ${t.id} (${t.assignedAgent}): ${t.title}`);
  }
  process.exit(0);
}

const goalIdx = args.indexOf('--goal');
const goal =
  goalIdx !== -1 && args[goalIdx + 1]
    ? args[goalIdx + 1]
    : 'Build and verify modular authentication middleware for Termux runtime';

const inlineRunner = `
import { EmpireOrchestrator } from './src/orchestrator/dagEngine';
import { runDiagnosticSuite } from './src/diagnostics';

async function main() {
  const orch = new EmpireOrchestrator();
  if (${JSON.stringify(args.includes('--stop'))}) {
    const stopped = orch.emergencyStop();
    console.log('Emergency Stop executed. Status:', stopped.status);
    return;
  }
  console.log('Executing Goal:', ${JSON.stringify(goal)});
  const state = await orch.startGoal(${JSON.stringify(goal)});
  console.log('\\n--- DAG Execution Complete ---');
  console.log('Final Status:', state.status);
  for (const t of state.tasks) {
    console.log(\`[\${t.status}] \${t.assignedAgent}: \${t.outputTldr || t.title}\`);
  }
  const diag = await runDiagnosticSuite();
  console.log(\`\\nSelf-Diagnostics: \${diag.passedChecks}/\${diag.totalChecks} checks passed.\`);
}
main();
`;

runViaTsx(['-e', inlineRunner]);

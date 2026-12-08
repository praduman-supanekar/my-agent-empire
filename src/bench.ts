import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateRiskGate } from './security/riskGate';
import { EmpireOrchestrator } from './orchestrator/dagEngine';
import type { AgentRole, ProposedAction } from './types/empire';

export interface BenchmarkMetrics {
  platform: string;
  arch: string;
  nodeVersion: string;
  cpuCores: number;
  rssMb: number;
  heapUsedMb: number;
  riskGateEvalCount: number;
  riskGateDurationMs: number;
  riskGateOpsPerSec: number;
  dagLatencyMs: number;
  dagTasksCompleted: number;
}

export async function runPocketSwarmBenchmark(): Promise<BenchmarkMetrics> {
  // 1. Measure 4-Tier Risk Gate throughput over 1,000 shell/file evaluations
  const sampleActions: Array<{
    agent: AgentRole;
    action: ProposedAction;
    readPaths: string[];
    writePaths: string[];
  }> = [
    {
      agent: 'RESEARCH_AGENT',
      action: { type: 'READ_FILE', targetPath: 'src/index.ts' },
      readPaths: ['src/**'],
      writePaths: [],
    },
    {
      agent: 'CODING_AGENT',
      action: { type: 'WRITE_FILE', targetPath: 'src/feature.ts' },
      readPaths: ['src/**'],
      writePaths: ['src/**'],
    },
    {
      agent: 'TESTING_AGENT',
      action: { type: 'RUN_TEST', command: 'node --test src/feature.test.ts' },
      readPaths: ['src/**'],
      writePaths: ['src/tests/**'],
    },
    {
      agent: 'CODING_AGENT',
      action: { type: 'SHELL_CMD', command: 'git push origin main' },
      readPaths: ['src/**'],
      writePaths: ['src/**'],
    },
    {
      agent: 'CODING_AGENT',
      action: { type: 'SHELL_CMD', command: 'rm -rf /' },
      readPaths: ['src/**'],
      writePaths: ['src/**'],
    },
  ];

  const evalCount = 1000;
  const rgStart = performance.now();
  for (let i = 0; i < evalCount; i++) {
    const item = sampleActions[i % sampleActions.length];
    evaluateRiskGate({
      agent: item.agent,
      action: item.action,
      assignedReadPaths: item.readPaths,
      assignedWritePaths: item.writePaths,
    });
  }
  const riskGateDurationMs = Math.max(0.05, performance.now() - rgStart);
  const riskGateOpsPerSec = Math.round((evalCount / riskGateDurationMs) * 1000);

  // 2. Measure Full 7-Agent Mock DAG End-to-End Orchestration Latency
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-swarm-bench-'));
  const dagStart = performance.now();
  let dagTasksCompleted = 0;
  try {
    const orch = new EmpireOrchestrator({
      stateFilePath: path.join(tmpDir, 'state.json'),
      workspaceRoot: tmpDir,
      workspaceDir: path.join(tmpDir, 'bench-workspace'),
    });
    const finalState = await orch.startGoal(
      'Benchmark 7-agent DAG orchestration latency and SHA-256 locking',
      { provider: 'mock' }
    );
    dagTasksCompleted = finalState.tasks.filter(
      (t) => t.status === 'COMPLETED'
    ).length;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const dagLatencyMs = Math.round((performance.now() - dagStart) * 10) / 10;

  // 3. Measure Process Memory Footprint
  const mem = process.memoryUsage();
  const rssMb = Math.round((mem.rss / 1024 / 1024) * 10) / 10;
  const heapUsedMb = Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10;

  return {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    cpuCores: os.cpus()?.length || 1,
    rssMb,
    heapUsedMb,
    riskGateEvalCount: evalCount,
    riskGateDurationMs: Math.round(riskGateDurationMs * 100) / 100,
    riskGateOpsPerSec,
    dagLatencyMs,
    dagTasksCompleted,
  };
}

function getPackageVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      version?: string;
    };
    return pkg.version || '1.2.0';
  } catch {
    return '1.2.0';
  }
}

export function formatBenchmarkMarkdown(m: BenchmarkMetrics): string {
  const version = getPackageVersion();
  return [
    `### PocketSwarm v${version} — Real Runtime Benchmark`,
    '',
    `Measured live on \`${m.platform}/${m.arch}\` (Node \`${m.nodeVersion}\`, ${m.cpuCores} CPU cores):`,
    '',
    '| Metric | Measured Value | Target / Budget |',
    '| :--- | :--- | :--- |',
    `| **Process RSS Memory** | \`${m.rssMb} MB\` | \`< 250 MB\` (6 GB Termux Safe) |`,
    `| **V8 Heap Used** | \`${m.heapUsedMb} MB\` | \`< 80 MB\` |`,
    `| **4-Tier Risk Gate Throughput** | \`${m.riskGateOpsPerSec.toLocaleString()} evals/sec\` (\`${m.riskGateDurationMs} ms\` / 1,000 cmds) | \`> 10,000 evals/sec\` |`,
    `| **7-Agent Mock DAG Latency** | \`${m.dagLatencyMs} ms\` (${m.dagTasksCompleted}/6 worker tasks + Coordinator) | \`< 1,000 ms\` |`,
    `| **Runtime Platform** | \`${m.platform} (${m.arch})\` · Node \`${m.nodeVersion}\` | Zero Docker / Native Node |`,
    '',
  ].join('\n');
}

async function main() {
  const metrics = await runPocketSwarmBenchmark();
  console.log(formatBenchmarkMarkdown(metrics));
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('bench.ts') ||
    process.argv[1].endsWith('bench.js'));

if (isDirectRun) {
  main().catch((err) => {
    console.error('Benchmark failed:', err);
    process.exit(1);
  });
}

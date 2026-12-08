import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ProofTaskEntry {
  id: string;
  agent: string;
  status: string;
  tldr: string;
  complexityTier?: string;
}

export interface ProofTestSummary {
  passed: number;
  failed: number;
  exitCode: number;
  sandboxed: boolean;
}

export interface ProofSecuritySummary {
  tier3Blocked: number;
  tier2Approved: number;
  secretRedactions: number;
}

export interface ProofWorkspaceFileEntry {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface ProofStepChainEntry {
  index: number;
  taskId: string;
  agent: string;
  status: string;
  tldr: string;
  prevHash: string;
  stepHash: string;
}

export interface ExecutionProofBundle {
  version: '3.0.0';
  runId: string;
  goal: string;
  workspaceDir: string;
  generatedAt: string;
  files: ProofWorkspaceFileEntry[];
  stepChain: ProofStepChainEntry[];
  testSummary: ProofTestSummary;
  securitySummary: ProofSecuritySummary;
  rootProofHash: string;
  proofFilePath?: string;
}

export interface GenerateExecutionProofParams {
  runId: string;
  goal: string;
  workspaceDir: string;
  tasks: ProofTaskEntry[];
  testSummary: ProofTestSummary;
  securitySummary: ProofSecuritySummary;
}

const GENESIS_PREV_HASH = '0'.repeat(64);
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.pocket-swarm',
  'dist',
]);

/**
 * Produces a deterministic, canonical JSON string with recursively sorted object keys.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const key of sortedKeys) {
    if (obj[key] === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`);
  }
  return `{${pairs.join(',')}}`;
}

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function scanWorkspaceFileHashes(
  workspaceDir: string
): ProofWorkspaceFileEntry[] {
  const resolvedRoot = path.resolve(workspaceDir);
  if (!fs.existsSync(resolvedRoot)) {
    return [];
  }

  const results: ProofWorkspaceFileEntry[] = [];

  const walk = (currentDir: string) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name === '.env' || entry.name.startsWith('.env.')) continue;

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const relPath = path
          .relative(resolvedRoot, fullPath)
          .replace(/\\/g, '/');
        const buf = fs.readFileSync(fullPath);
        results.push({
          path: relPath,
          sha256: sha256Hex(buf),
          sizeBytes: buf.byteLength,
        });
      }
    }
  };

  walk(resolvedRoot);
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

function computeStepHash(
  prevHash: string,
  stepPayload: {
    index: number;
    taskId: string;
    agent: string;
    status: string;
    tldr: string;
  }
): string {
  return sha256Hex(prevHash + canonicalJson(stepPayload));
}

function computeRootProofHash(bundleCore: {
  version: '3.0.0';
  runId: string;
  goal: string;
  files: ProofWorkspaceFileEntry[];
  stepChain: ProofStepChainEntry[];
  lastStepHash: string;
  testSummary: ProofTestSummary;
  securitySummary: ProofSecuritySummary;
}): string {
  return sha256Hex(canonicalJson(bundleCore));
}

/**
 * Generates a tamper-evident SHA-256 hash-chained Execution Proof Bundle for a swarm run
 * and atomically writes `<workspaceDir>/.pocket-swarm/proof-<runId>.json` (plus `proof-latest.json`).
 */
export function generateExecutionProof(
  params: GenerateExecutionProofParams
): ExecutionProofBundle {
  const resolvedWorkspace = path.resolve(params.workspaceDir);
  const files = scanWorkspaceFileHashes(resolvedWorkspace);

  const stepChain: ProofStepChainEntry[] = [];
  let prevHash = GENESIS_PREV_HASH;

  for (let i = 0; i < params.tasks.length; i++) {
    const t = params.tasks[i];
    const stepPayload = {
      index: i,
      taskId: String(t.id),
      agent: String(t.agent),
      status: String(t.status),
      tldr: String(t.tldr || ''),
    };
    const stepHash = computeStepHash(prevHash, stepPayload);
    stepChain.push({
      ...stepPayload,
      prevHash,
      stepHash,
    });
    prevHash = stepHash;
  }

  const normalizedTestSummary: ProofTestSummary = {
    passed: Number(params.testSummary.passed || 0),
    failed: Number(params.testSummary.failed || 0),
    exitCode: Number(params.testSummary.exitCode ?? 0),
    sandboxed: Boolean(params.testSummary.sandboxed),
  };

  const normalizedSecuritySummary: ProofSecuritySummary = {
    tier3Blocked: Number(params.securitySummary.tier3Blocked || 0),
    tier2Approved: Number(params.securitySummary.tier2Approved || 0),
    secretRedactions: Number(params.securitySummary.secretRedactions || 0),
  };

  const rootProofHash = computeRootProofHash({
    version: '3.0.0',
    runId: params.runId,
    goal: params.goal,
    files,
    stepChain,
    lastStepHash: prevHash,
    testSummary: normalizedTestSummary,
    securitySummary: normalizedSecuritySummary,
  });

  const proofDir = path.join(resolvedWorkspace, '.pocket-swarm');
  if (!fs.existsSync(proofDir)) {
    fs.mkdirSync(proofDir, { recursive: true });
  }

  const safeRunId = (params.runId || 'run').replace(/[^A-Za-z0-9_.-]/g, '_');
  const proofFilePath = path.join(proofDir, `proof-${safeRunId}.json`);
  const latestFilePath = path.join(proofDir, 'proof-latest.json');

  const bundle: ExecutionProofBundle = {
    version: '3.0.0',
    runId: params.runId,
    goal: params.goal,
    workspaceDir: params.workspaceDir,
    generatedAt: new Date().toISOString(),
    files,
    stepChain,
    testSummary: normalizedTestSummary,
    securitySummary: normalizedSecuritySummary,
    rootProofHash,
    proofFilePath,
  };

  const serialized = JSON.stringify(bundle, null, 2);
  const tmpPath = `${proofFilePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, proofFilePath);

  const tmpLatest = `${latestFilePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpLatest, serialized, 'utf8');
  fs.renameSync(tmpLatest, latestFilePath);

  return bundle;
}

/**
 * Verifies a Tamper-Evident Execution Proof Bundle by recomputing every hash-chained step
 * and the `rootProofHash`. If even 1 byte of the goal, file hash, step log, or test pass/fail
 * count is altered after generation, returns `{ valid: false, reason }`.
 */
export function verifyExecutionProof(
  proof: ExecutionProofBundle
): { valid: boolean; reason?: string; computedRootHash?: string } {
  if (!proof || typeof proof !== 'object') {
    return { valid: false, reason: 'Proof bundle is missing or not an object' };
  }

  if (proof.version !== '3.0.0') {
    return {
      valid: false,
      reason: `Unsupported proof bundle version: ${String(proof.version)}`,
    };
  }

  if (!Array.isArray(proof.stepChain) || !Array.isArray(proof.files)) {
    return {
      valid: false,
      reason: 'Proof bundle is missing stepChain or files array',
    };
  }

  let prevHash = GENESIS_PREV_HASH;
  for (let i = 0; i < proof.stepChain.length; i++) {
    const step = proof.stepChain[i];
    if (step.prevHash !== prevHash) {
      return {
        valid: false,
        reason: `Broken hash chain at step ${i} (${step.taskId}): expected prevHash ${prevHash.slice(0, 12)}, got ${String(step.prevHash).slice(0, 12)}`,
      };
    }

    const expectedStepHash = computeStepHash(prevHash, {
      index: step.index,
      taskId: step.taskId,
      agent: step.agent,
      status: step.status,
      tldr: step.tldr,
    });

    if (step.stepHash !== expectedStepHash) {
      return {
        valid: false,
        reason: `Tampered step hash at step ${i} (${step.taskId}): expected ${expectedStepHash.slice(0, 12)}, got ${String(step.stepHash).slice(0, 12)}`,
      };
    }

    prevHash = expectedStepHash;
  }

  const computedRootHash = computeRootProofHash({
    version: '3.0.0',
    runId: proof.runId,
    goal: proof.goal,
    files: proof.files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
    })),
    stepChain: proof.stepChain.map((s) => ({
      index: s.index,
      taskId: s.taskId,
      agent: s.agent,
      status: s.status,
      tldr: s.tldr,
      prevHash: s.prevHash,
      stepHash: s.stepHash,
    })),
    lastStepHash: prevHash,
    testSummary: {
      passed: Number(proof.testSummary?.passed ?? 0),
      failed: Number(proof.testSummary?.failed ?? 0),
      exitCode: Number(proof.testSummary?.exitCode ?? 0),
      sandboxed: Boolean(proof.testSummary?.sandboxed),
    },
    securitySummary: {
      tier3Blocked: Number(proof.securitySummary?.tier3Blocked ?? 0),
      tier2Approved: Number(proof.securitySummary?.tier2Approved ?? 0),
      secretRedactions: Number(proof.securitySummary?.secretRedactions ?? 0),
    },
  });

  if (computedRootHash !== proof.rootProofHash) {
    return {
      valid: false,
      reason: `Root proof hash mismatch: expected ${computedRootHash.slice(0, 16)}, got ${String(proof.rootProofHash).slice(0, 16)} (bundle tampered after generation)`,
      computedRootHash,
    };
  }

  return {
    valid: true,
    computedRootHash,
  };
}

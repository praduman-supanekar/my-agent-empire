import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveWorkspaceJail } from '../security/riskGate';

export interface SnapshotMetadataInput {
  label: string;
  agent: string;
  taskId?: string;
}

export interface SnapshotStepManifest {
  stepId: string;
  timestamp: string;
  label: string;
  agent: string;
  taskId?: string;
  fileCount: number;
  totalBytes: number;
  files: Record<string, { sha256: string; bytes: number }>;
}

export interface SnapshotStepSummary {
  stepId: string;
  timestamp: string;
  label: string;
  agent: string;
  taskId?: string;
  fileCount: number;
  totalBytes: number;
}

export interface SnapshotDiffResult {
  stepId: string;
  added: string[];
  modified: string[];
  deleted: string[];
  summary: string;
}

export interface SnapshotRestoreResult {
  stepId: string;
  restoredFiles: string[];
  removedFiles: string[];
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.pocket-swarm',
  'dist',
  'build',
  'coverage',
  '.playwright-cli',
]);

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function getSnapshotsPaths(workspaceDir: string): {
  baseReal: string;
  snapshotsDir: string;
  blobsDir: string;
  stepsFile: string;
} {
  const resolved = path.resolve(workspaceDir);
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  const baseReal = fs.realpathSync(resolved);
  const snapshotsDir = path.join(baseReal, '.pocket-swarm', 'snapshots');
  const blobsDir = path.join(snapshotsDir, 'blobs');
  const stepsFile = path.join(snapshotsDir, 'steps.json');
  return { baseReal, snapshotsDir, blobsDir, stepsFile };
}

function walkWorkspaceFiles(baseReal: string): Array<{
  relPath: string;
  absPath: string;
}> {
  const results: Array<{ relPath: string; absPath: string }> = [];

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.env')) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;

      const full = path.join(dir, entry.name);
      try {
        const real = fs.realpathSync(full);
        if (real !== baseReal && !real.startsWith(baseReal + path.sep)) {
          continue;
        }
      } catch {
        continue;
      }

      const rel = path.relative(baseReal, full).replace(/\\/g, '/');
      const jail = resolveWorkspaceJail(rel, baseReal);
      if (!jail.safe) continue;

      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push({ relPath: rel, absPath: full });
      }
    }
  };

  walk(baseReal);
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function readAllStepManifests(stepsFile: string): SnapshotStepManifest[] {
  if (!fs.existsSync(stepsFile)) return [];
  try {
    const raw = fs.readFileSync(stepsFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SnapshotStepManifest[]) : [];
  } catch {
    return [];
  }
}

function writeAllStepManifestsAtomic(
  stepsFile: string,
  steps: SnapshotStepManifest[]
): void {
  const dir = path.dirname(stepsFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${stepsFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(steps, null, 2), 'utf8');
  fs.renameSync(tmpPath, stepsFile);
}

/**
 * Captures a crash-safe, SHA-256 content-addressed snapshot of all workspace files.
 * Never touches, renames, or locks the user's `.git` directory, and works in non-Git folders.
 */
export function captureSnapshot(
  workspaceDir: string,
  meta: SnapshotMetadataInput
): SnapshotStepSummary {
  const { baseReal, blobsDir, stepsFile } = getSnapshotsPaths(workspaceDir);
  if (!fs.existsSync(blobsDir)) {
    fs.mkdirSync(blobsDir, { recursive: true });
  }

  const existingSteps = readAllStepManifests(stepsFile);
  const seqNum = existingSteps.length + 1;
  const stepId = `step-${String(seqNum).padStart(4, '0')}-${Date.now().toString(36)}`;
  const timestamp = new Date().toISOString();

  const filesWalked = walkWorkspaceFiles(baseReal);
  const filesRecord: Record<string, { sha256: string; bytes: number }> = {};
  let totalBytes = 0;

  for (const item of filesWalked) {
    const buf = fs.readFileSync(item.absPath);
    const hash = sha256Buffer(buf);
    const blobPath = path.join(blobsDir, hash);

    if (!fs.existsSync(blobPath)) {
      const tmpBlob = `${blobPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpBlob, buf);
      fs.renameSync(tmpBlob, blobPath);
    }

    filesRecord[item.relPath] = {
      sha256: hash,
      bytes: buf.byteLength,
    };
    totalBytes += buf.byteLength;
  }

  const manifest: SnapshotStepManifest = {
    stepId,
    timestamp,
    label: meta.label,
    agent: meta.agent,
    taskId: meta.taskId,
    fileCount: filesWalked.length,
    totalBytes,
    files: filesRecord,
  };

  existingSteps.push(manifest);
  writeAllStepManifestsAtomic(stepsFile, existingSteps);

  return {
    stepId,
    timestamp,
    label: meta.label,
    agent: meta.agent,
    taskId: meta.taskId,
    fileCount: filesWalked.length,
    totalBytes,
  };
}

/**
 * Returns the ordered list of captured snapshots in `workspaceDir`.
 */
export function listSnapshots(workspaceDir: string): SnapshotStepSummary[] {
  const { stepsFile } = getSnapshotsPaths(workspaceDir);
  const manifests = readAllStepManifests(stepsFile);
  return manifests.map((m) => ({
    stepId: m.stepId,
    timestamp: m.timestamp,
    label: m.label,
    agent: m.agent,
    taskId: m.taskId,
    fileCount: m.fileCount,
    totalBytes: m.totalBytes,
  }));
}

/**
 * Compares the current workspace files against the snapshot identified by `stepId`.
 * - `added`: files present in current workspace that did not exist in `stepId`
 * - `modified`: files present in both whose SHA-256 changed since `stepId`
 * - `deleted`: files present in `stepId` that are now missing from current workspace
 */
export function diffSnapshot(
  workspaceDir: string,
  stepId: string
): SnapshotDiffResult {
  const { baseReal, stepsFile } = getSnapshotsPaths(workspaceDir);
  const manifests = readAllStepManifests(stepsFile);
  const target = manifests.find((m) => m.stepId === stepId);
  if (!target) {
    throw new Error(`Snapshot step not found: ${stepId}`);
  }

  const currentFiles = walkWorkspaceFiles(baseReal);
  const currentHashes = new Map<string, string>();
  for (const f of currentFiles) {
    const buf = fs.readFileSync(f.absPath);
    currentHashes.set(f.relPath, sha256Buffer(buf));
  }

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const [relPath, curHash] of currentHashes.entries()) {
    const snapEntry = target.files[relPath];
    if (!snapEntry) {
      added.push(relPath);
    } else if (snapEntry.sha256 !== curHash) {
      modified.push(relPath);
    }
  }

  for (const snapPath of Object.keys(target.files)) {
    if (!currentHashes.has(snapPath)) {
      deleted.push(snapPath);
    }
  }

  added.sort();
  modified.sort();
  deleted.sort();

  const summary = `Diff vs ${stepId} (${target.label}): +${added.length} added, ~${modified.length} modified, -${deleted.length} deleted`;
  return {
    stepId,
    added,
    modified,
    deleted,
    summary,
  };
}

/**
 * Atomically restores the workspace to the exact state captured at `stepId`:
 * - Restores all modified and deleted files from content-addressed SHA-256 blobs
 * - Removes any files inside the workspace jail that were added after `stepId`
 */
export function restoreSnapshot(
  workspaceDir: string,
  stepId: string
): SnapshotRestoreResult {
  const { baseReal, blobsDir, stepsFile } = getSnapshotsPaths(workspaceDir);
  const manifests = readAllStepManifests(stepsFile);
  const target = manifests.find((m) => m.stepId === stepId);
  if (!target) {
    throw new Error(`Snapshot step not found: ${stepId}`);
  }

  const currentFiles = walkWorkspaceFiles(baseReal);
  const currentMap = new Map<string, string>();
  for (const f of currentFiles) {
    currentMap.set(f.relPath, f.absPath);
  }

  const removedFiles: string[] = [];
  const restoredFiles: string[] = [];

  // 1. Remove files added after `stepId` (strictly verified inside workspace jail)
  for (const [relPath, absPath] of currentMap.entries()) {
    if (!target.files[relPath]) {
      const jail = resolveWorkspaceJail(relPath, baseReal);
      if (jail.safe && fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
        removedFiles.push(relPath);
      }
    }
  }

  // 2. Restore missing or modified files from deduplicated SHA-256 blobs atomically
  for (const [relPath, fileMeta] of Object.entries(target.files)) {
    const jail = resolveWorkspaceJail(relPath, baseReal);
    if (!jail.safe) continue;

    const absTarget = path.resolve(baseReal, jail.canonicalPath);
    let needsRestore = !fs.existsSync(absTarget);
    if (!needsRestore) {
      const curBuf = fs.readFileSync(absTarget);
      if (sha256Buffer(curBuf) !== fileMeta.sha256) {
        needsRestore = true;
      }
    }

    if (needsRestore) {
      const blobPath = path.join(blobsDir, fileMeta.sha256);
      if (!fs.existsSync(blobPath)) {
        throw new Error(
          `Missing SHA-256 blob ${fileMeta.sha256} for ${relPath} in snapshot ${stepId}`
        );
      }
      const blobBuf = fs.readFileSync(blobPath);
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      const tmpRestore = `${absTarget}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpRestore, blobBuf);
      fs.renameSync(tmpRestore, absTarget);
      restoredFiles.push(relPath);
    }
  }

  return {
    stepId,
    restoredFiles: restoredFiles.sort(),
    removedFiles: removedFiles.sort(),
  };
}

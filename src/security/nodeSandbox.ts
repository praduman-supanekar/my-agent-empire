import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets, resolveWorkspaceJail } from './riskGate';
import { createScrubbedChildEnv } from '../tools/workspaceTools';

export interface SandboxedNodeTestParams {
  workspaceDir: string;
  targetFile?: string;
  timeoutMs?: number;
}

export interface SandboxedNodeTestResult {
  ok: boolean;
  passed: number;
  failed: number;
  exitCode: number | null;
  sandboxed: true;
  permissionFlag: string;
  accessDeniedBlocked: boolean;
  blockedByPermissionSandbox: boolean;
  stdout: string;
  stderr: string;
  combinedOutput: string;
}

/**
 * Auto-detects the Node.js permission model CLI flag for the active runtime:
 * - Node >= 24: `--permission`
 * - Node 20–23: `--experimental-permission`
 */
export function getNodePermissionFlag(
  nodeVersionOrMajor: string | number = process.versions.node
): '--permission' | '--experimental-permission' {
  const major =
    typeof nodeVersionOrMajor === 'number'
      ? nodeVersionOrMajor
      : Number(String(nodeVersionOrMajor || '22.0.0').split('.')[0]);
  return major >= 24 ? '--permission' : '--experimental-permission';
}

function discoverTestFileInWorkspace(workspaceDir: string): string | null {
  const ignored = new Set(['node_modules', '.git', '.pocket-swarm', 'dist']);
  const walk = (dir: string): string | null => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (ignored.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = walk(fullPath);
        if (found) return found;
      } else if (
        /\.(test|spec)\.(js|mjs|cjs)$/i.test(entry.name)
      ) {
        return fullPath;
      }
    }
    return null;
  };
  return walk(workspaceDir);
}

/**
 * Executes an untrusted generated JS/MJS test file inside Node's native deny-by-default
 * permission micro-sandbox (`--permission` / `--experimental-permission`):
 * - Grants read-only filesystem access ONLY to `resolvedWorkspaceDir` (`--allow-fs-read=<dir>`)
 * - Executes `node:test` scripts directly in-process without needing `--allow-child-process` or `--allow-worker`
 * - Denies `--allow-child-process`, `--allow-worker`, and `--allow-fs-write`
 * - Uses `createScrubbedChildEnv()` so API keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, etc.) are never exposed
 */
export function runSandboxedNodeTest(
  params: SandboxedNodeTestParams
): SandboxedNodeTestResult {
  const resolvedWorkspace = path.resolve(params.workspaceDir);
  if (!fs.existsSync(resolvedWorkspace)) {
    fs.mkdirSync(resolvedWorkspace, { recursive: true });
  }
  const realWorkspace = fs.realpathSync(resolvedWorkspace);
  const permissionFlag = getNodePermissionFlag();
  const timeoutMs = Math.max(1000, Math.min(60_000, params.timeoutMs ?? 30_000));

  const relTarget = (params.targetFile || '').replace(/^\.\//, '').trim();
  if (relTarget) {
    const jail = resolveWorkspaceJail(relTarget, realWorkspace);
    if (!jail.safe) {
      const msg = `Tier 3 Workspace Jail Block: ${
        jail.reason || 'Test target path outside workspace'
      }`;
      return {
        ok: false,
        passed: 0,
        failed: 1,
        exitCode: 1,
        sandboxed: true,
        permissionFlag,
        accessDeniedBlocked: true,
        blockedByPermissionSandbox: true,
        stdout: '',
        stderr: msg,
        combinedOutput: msg,
      };
    }
  }

  let targetAbs = relTarget
    ? path.resolve(realWorkspace, relTarget)
    : discoverTestFileInWorkspace(realWorkspace);

  if (targetAbs && fs.existsSync(targetAbs) && fs.statSync(targetAbs).isDirectory()) {
    targetAbs = discoverTestFileInWorkspace(targetAbs);
  }

  if (!targetAbs || !fs.existsSync(targetAbs)) {
    const msg = `No test file found in workspace (${relTarget || realWorkspace})`;
    return {
      ok: false,
      passed: 0,
      failed: 1,
      exitCode: 1,
      sandboxed: true,
      permissionFlag,
      accessDeniedBlocked: false,
      blockedByPermissionSandbox: false,
      stdout: '',
      stderr: msg,
      combinedOutput: msg,
    };
  }

  // Build Node CLI arguments with strict deny-by-default permission sandbox
  const nodeArgs: string[] = [
    permissionFlag,
    `--allow-fs-read=${realWorkspace}`,
  ];
  if (resolvedWorkspace !== realWorkspace) {
    nodeArgs.push(`--allow-fs-read=${resolvedWorkspace}`);
  }

  // Support ES Modules cleanly inside isolated temp folders that don't have their own package.json
  const major = Number((process.versions.node || '22').split('.')[0]);
  if (major >= 22) {
    nodeArgs.push('--experimental-default-type=module');
  }

  nodeArgs.push(targetAbs);

  const proc = spawnSync(process.execPath, nodeArgs, {
    cwd: realWorkspace,
    env: createScrubbedChildEnv(process.env),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
  });

  const stdout = redactSecrets((proc.stdout || '').slice(0, 32 * 1024));
  const stderr = redactSecrets((proc.stderr || '').slice(0, 32 * 1024));
  const combinedOutput = redactSecrets(
    `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
  );

  const accessDeniedBlocked =
    combinedOutput.includes('ERR_ACCESS_DENIED') ||
    combinedOutput.includes('Access to this API has been restricted');

  const passMatch = combinedOutput.match(
    /(?:#\s*pass\s+(\d+)|ℹ\s*pass\s+(\d+)|\bpass\s+(\d+))/i
  );
  const failMatch = combinedOutput.match(
    /(?:#\s*fail\s+(\d+)|ℹ\s*fail\s+(\d+)|\bfail\s+(\d+))/i
  );

  const exitCode = proc.status;
  const passed = passMatch
    ? Number(passMatch[1] || passMatch[2] || passMatch[3])
    : exitCode === 0 && !accessDeniedBlocked
    ? 1
    : 0;
  const failed = failMatch
    ? Number(failMatch[1] || failMatch[2] || failMatch[3])
    : exitCode === 0 && !accessDeniedBlocked
    ? 0
    : 1;

  return {
    ok: exitCode === 0 && failed === 0 && !accessDeniedBlocked && !proc.error,
    passed,
    failed: accessDeniedBlocked && failed === 0 ? 1 : failed,
    exitCode,
    sandboxed: true,
    permissionFlag,
    accessDeniedBlocked,
    blockedByPermissionSandbox: accessDeniedBlocked,
    stdout,
    stderr,
    combinedOutput,
  };
}

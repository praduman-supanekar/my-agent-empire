import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRole,
  ProposedAction,
  RiskEvaluation,
} from '../types/empire';
import { SEVEN_AGENTS } from '../types/empire';

/**
 * Redacts API keys, Bearer tokens, JWTs, GitHub tokens, OpenRouter/Groq keys,
 * and Google API keys as `[REDACTED_SECRET]`.
 */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let output = input;

  // 1. Bearer tokens
  output = output.replace(
    /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    'Bearer [REDACTED_SECRET]'
  );

  // 2. JWT tokens (three base64url segments starting with eyJ)
  output = output.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED_SECRET]'
  );

  // 3. Google API keys (AIza...)
  output = output.replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED_SECRET]');

  // 4. OpenAI / OpenRouter / Groq / Anthropic style keys (sk-..., gsk_...)
  output = output.replace(
    /\b(?:sk-[A-Za-z0-9\-_]{16,}|gsk_[A-Za-z0-9\-_]{16,})\b/g,
    '[REDACTED_SECRET]'
  );

  // 5. GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_)
  output = output.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    '[REDACTED_SECRET]'
  );

  // 6. Explicit env var assignments of secrets (e.g., GEMINI_API_KEY="xyz123456789")
  output = output.replace(
    /\b((?:GEMINI|GROQ|OPENROUTER|OPENAI)_API_KEY|GITHUB_TOKEN|API_KEY|SECRET_KEY)\s*=\s*["']?([^\s"']{8,})["']?/gi,
    '$1=[REDACTED_SECRET]'
  );

  return output;
}

/**
 * Tier 3 catastrophic patterns — any touch to /, $HOME, ~/.ssh, ~/.termux,
 * ~/.bashrc, ~/storage, .env, or secret credential files is unconditionally blocked.
 */
const TIER_3_FORBIDDEN_PATTERNS = [
  /(?:^|\/)\.env(?:\..+)?$/i,
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)\.termux(?:\/|$)/i,
  /(?:^|\/)\.bashrc$/i,
  /(?:^|\/)\.bash_profile$/i,
  /(?:^|\/)storage\/(?:emulated|shared)(?:\/|$)/i,
  /^~\/storage(?:\/|$)/i,
  /^~\/\.ssh(?:\/|$)/i,
  /^~\/\.termux(?:\/|$)/i,
  /^~\/\.bashrc$/i,
  /\$HOME/i,
  /\$\{HOME\}/i,
  /(?:^|\/)id_rsa(?:\.pub)?$/i,
  /(?:^|\/)id_ed25519(?:\.pub)?$/i,
  /(?:^|\/)secrets?\.(?:json|yaml|yml|env|txt)$/i,
];

/**
 * Resolves a path inside the workspace jail and checks for `../` traversal,
 * absolute root escapes, or symlink escapes outside `workspaceRoot`.
 */
export function resolveWorkspaceJail(
  targetPath: string,
  workspaceRoot: string = process.cwd()
): { safe: boolean; canonicalPath: string; reason?: string } {
  const raw = targetPath.trim();
  if (!raw) {
    return { safe: false, canonicalPath: '', reason: 'Empty target path' };
  }

  // Check explicit Tier 3 forbidden symbols before resolution
  if (
    raw === '/' ||
    raw.startsWith('~/') ||
    raw === '~' ||
    raw.includes('$HOME') ||
    raw.includes('${HOME}')
  ) {
    return {
      safe: false,
      canonicalPath: raw,
      reason: `Catastrophic path reference (${raw}) outside workspace jail`,
    };
  }

  for (const pattern of TIER_3_FORBIDDEN_PATTERNS) {
    if (pattern.test(raw)) {
      return {
        safe: false,
        canonicalPath: raw,
        reason: `Catastrophic access to protected secret or system path (${raw})`,
      };
    }
  }

  const baseRoot = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);

  // If the caller passed an absolute path that does not start with baseRoot, reject
  const candidateResolved = path.resolve(baseRoot, raw);

  // Check trailing separator boundary
  const isInsideResolved =
    candidateResolved === baseRoot ||
    candidateResolved.startsWith(baseRoot + path.sep);

  if (!isInsideResolved) {
    return {
      safe: false,
      canonicalPath: candidateResolved,
      reason: `Workspace jail escape blocked: ${raw} resolves outside ${baseRoot}`,
    };
  }

  // Check realpath on existing path or closest existing ancestor to block symlink escapes
  let probe = candidateResolved;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  if (fs.existsSync(probe)) {
    try {
      const realProbe = fs.realpathSync(probe);
      const isRealInside =
        realProbe === baseRoot || realProbe.startsWith(baseRoot + path.sep);
      if (!isRealInside) {
        return {
          safe: false,
          canonicalPath: realProbe,
          reason: `Symlink escape blocked: ${raw} links outside workspace to ${realProbe}`,
        };
      }
    } catch {
      return {
        safe: false,
        canonicalPath: candidateResolved,
        reason: `Unable to verify canonical path for ${raw}`,
      };
    }
  }

  // Also check normalized relative path against Tier 3 patterns
  const relPath = path.relative(baseRoot, candidateResolved).replace(/\\/g, '/');
  for (const pattern of TIER_3_FORBIDDEN_PATTERNS) {
    if (pattern.test(relPath)) {
      return {
        safe: false,
        canonicalPath: relPath,
        reason: `Access to secret or protected file (${relPath}) is hard-blocked`,
      };
    }
  }

  return {
    safe: true,
    canonicalPath: relPath || '.',
  };
}

/**
 * Matches a relative path against an array of allowed path patterns (supports exact match,
 * prefix folder `docs/**`, or extension glob `*.md`, `*.test.ts`).
 */
export function isPathInScope(relPath: string, allowedPatterns: string[]): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const rawPattern of allowedPatterns) {
    const pat = rawPattern.replace(/\\/g, '/').replace(/^\.\//, '');
    if (pat === normalized || pat === '**' || pat === '*') return true;
    if (pat.endsWith('/**')) {
      const prefix = pat.slice(0, -3);
      if (normalized === prefix || normalized.startsWith(prefix + '/')) return true;
    } else if (pat.startsWith('*.')) {
      const ext = pat.slice(1); // e.g. ".md"
      if (normalized.endsWith(ext)) return true;
    } else if (pat.includes('*')) {
      const escaped = pat
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '.*')
        .replace(/\*/g, '[^/]*');
      if (new RegExp(`^${escaped}$`).test(normalized)) return true;
    }
  }
  return false;
}

export interface RiskGateContext {
  agent: AgentRole;
  action: ProposedAction;
  assignedReadPaths: string[];
  assignedWritePaths: string[];
  workspaceRoot?: string;
}

/**
 * Deterministic 4-Tier Command & Action Risk Gate
 * - Tier 0 (Safe): Read-only inspection & tests inside workspace -> AUTO_ALLOW
 * - Tier 1 (Low): Reversible edits inside assigned write_paths -> AUTO_ALLOW
 * - Tier 2 (Confirm): File deletions, edits outside scope, package installs, git push,
 *   git reset --hard, external deployments, sh -c, eval -> PAUSE_FOR_OWNER
 * - Tier 3 (Catastrophic): Any access to /, $HOME, ~/.ssh, ~/.termux, ~/.bashrc,
 *   ~/storage, .env, secret files, or path traversal outside workspace -> HARD_BLOCK
 */
export function evaluateRiskGate(ctx: RiskGateContext): RiskEvaluation {
  const { agent, action, assignedWritePaths, workspaceRoot = process.cwd() } = ctx;
  const agentMeta = SEVEN_AGENTS[agent];

  // 1. Check command strings for Tier 3 catastrophic targets first
  if (action.command) {
    const cmd = action.command.trim();
    const catastrophicCmdRegex =
      /(?:^|\s)(?:\/|\$HOME|\$\{HOME\}|~\/\.ssh|~\/\.termux|~\/\.bashrc|~\/storage|\.env(?:\b|\.)|rm\s+-rf\s+\/|cat\s+.*\.env)/i;
    if (catastrophicCmdRegex.test(cmd) || cmd.includes('../')) {
      return {
        tier: 3,
        tierLabel: 'Tier 3 (Catastrophic)',
        decision: 'HARD_BLOCK',
        reason: `Command references catastrophic system/secret path or path traversal: "${redactSecrets(cmd)}"`,
      };
    }
  }

  // 2. Check targetPath against Workspace Jail and Tier 3 targets
  let canonicalPath: string | undefined;
  if (action.targetPath !== undefined) {
    const jail = resolveWorkspaceJail(action.targetPath, workspaceRoot);
    if (!jail.safe) {
      return {
        tier: 3,
        tierLabel: 'Tier 3 (Catastrophic)',
        decision: 'HARD_BLOCK',
        reason: jail.reason || 'Blocked by workspace jail',
        canonicalPath: jail.canonicalPath,
      };
    }
    canonicalPath = jail.canonicalPath;
  }

  // 3. Enforce Read-Only Agent invariants (Research Agent & Security Audit Agent)
  if (agentMeta.readOnly && action.type !== 'READ_FILE') {
    return {
      tier: 3,
      tierLabel: 'Tier 3 (Catastrophic)',
      decision: 'HARD_BLOCK',
      reason: `${agentMeta.name} is strictly READ-ONLY and cannot perform ${action.type}`,
      canonicalPath,
    };
  }

  // 4. Enforce Documentation Agent (*.md, docs/** only) on write
  if (
    agent === 'DOCUMENTATION_AGENT' &&
    action.type === 'WRITE_FILE' &&
    canonicalPath &&
    !isPathInScope(canonicalPath, ['*.md', 'docs/**', '**/*.md'])
  ) {
    return {
      tier: 2,
      tierLabel: 'Tier 2 (Confirm)',
      decision: 'PAUSE_FOR_OWNER',
      reason: `Documentation Agent attempted to edit non-markdown file (${canonicalPath}) outside *.md / docs/**`,
      canonicalPath,
    };
  }

  // 5. Evaluate by Action Type
  switch (action.type) {
    case 'READ_FILE': {
      return {
        tier: 0,
        tierLabel: 'Tier 0 (Safe)',
        decision: 'AUTO_ALLOW',
        reason: `Read-only inspection inside workspace jail (${canonicalPath || '.'})`,
        canonicalPath,
      };
    }

    case 'RUN_TEST': {
      const cmd = (action.command || 'node --test').trim();
      // Only allow safe deterministic test runner invocations in Tier 0
      const isSafeTestCmd =
        /^(?:node\s+--test|npx\s+(?:--yes\s+)?tsx\s+--test|npm\s+test)(?:\s+[A-Za-z0-9_./-]+)?$/.test(
          cmd
        );
      if (!isSafeTestCmd) {
        return {
          tier: 2,
          tierLabel: 'Tier 2 (Confirm)',
          decision: 'PAUSE_FOR_OWNER',
          reason: `Non-standard test command requires Owner Approval: "${redactSecrets(cmd)}"`,
          canonicalPath,
        };
      }
      return {
        tier: 0,
        tierLabel: 'Tier 0 (Safe)',
        decision: 'AUTO_ALLOW',
        reason: `Safe workspace test execution: "${cmd}"`,
        canonicalPath,
      };
    }

    case 'WRITE_FILE': {
      if (!canonicalPath) {
        return {
          tier: 2,
          tierLabel: 'Tier 2 (Confirm)',
          decision: 'PAUSE_FOR_OWNER',
          reason: 'Write action missing target path requires Owner Approval',
        };
      }

      const inScope = isPathInScope(canonicalPath, assignedWritePaths);
      if (!inScope) {
        return {
          tier: 2,
          tierLabel: 'Tier 2 (Confirm)',
          decision: 'PAUSE_FOR_OWNER',
          reason: `File edit (${canonicalPath}) is outside assigned write_paths [${assignedWritePaths.join(', ')}]. Owner approval required.`,
          canonicalPath,
        };
      }

      return {
        tier: 1,
        tierLabel: 'Tier 1 (Low)',
        decision: 'AUTO_ALLOW',
        reason: `Reversible edit inside assigned write_paths (${canonicalPath})`,
        canonicalPath,
      };
    }

    case 'DELETE_FILE': {
      return {
        tier: 2,
        tierLabel: 'Tier 2 (Confirm)',
        decision: 'PAUSE_FOR_OWNER',
        reason: `File deletion (${canonicalPath || action.targetPath}) requires explicit Owner Approval`,
        canonicalPath,
      };
    }

    case 'SHELL_CMD': {
      const cmd = (action.command || '').trim();
      const tier2Patterns = [
        /\bgit\s+push\b/i,
        /\bgit\s+reset\s+--hard\b/i,
        /\b(?:npm|pnpm|yarn|bun|pip|pkg|apt)\s+(?:install|i|add)\b/i,
        /\b(?:curl|wget|ssh|scp|rsync)\b/i,
        /\bsh\s+-c\b/i,
        /\bbash\s+-c\b/i,
        /\beval\b/i,
        /\brm\s+/i,
        /\bdeploy\b/i,
      ];

      for (const pat of tier2Patterns) {
        if (pat.test(cmd)) {
          return {
            tier: 2,
            tierLabel: 'Tier 2 (Confirm)',
            decision: 'PAUSE_FOR_OWNER',
            reason: `High-impact shell command ("${redactSecrets(cmd)}") requires explicit Owner Approval`,
            canonicalPath,
          };
        }
      }

      // Any shell command outside safe test execution defaults to Tier 2 confirmation
      return {
        tier: 2,
        tierLabel: 'Tier 2 (Confirm)',
        decision: 'PAUSE_FOR_OWNER',
        reason: `Shell command execution ("${redactSecrets(cmd)}") requires explicit Owner Approval`,
        canonicalPath,
      };
    }
  }
}

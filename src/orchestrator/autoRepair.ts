import type { ProviderId } from '../types/empire';
import {
  parseStructuredAgentJson,
  type StructuredAgentFileOutput,
} from './dagEngine';
import {
  ProviderRouter,
  sharedProviderRouter,
} from '../providers/providerRouter';
import {
  captureSnapshot,
  restoreSnapshot,
} from '../tools/snapshotStore';
import { WorkspaceToolEngine } from '../tools/workspaceTools';

export interface ParsedTestFailureSummary {
  passed: number;
  failed: number;
  failingTests: string[];
  errorMessages: string[];
  referencedFiles: string[];
}

export interface AutoRepairAttemptContext {
  cycle: number;
  workspaceDir: string;
  testFile: string;
  targetCodeFile: string;
  parsedFailures: ParsedTestFailureSummary;
  rawTestOutput: string;
  fileContents: Record<string, string>;
}

export interface AutoRepairProposal {
  tldr?: string;
  edits?: Array<{
    path: string;
    search: string;
    replace: string;
  }>;
  files?: Array<{
    path: string;
    content: string;
  }>;
}

export interface AutoRepairCycleRecord {
  cycle: number;
  snapshotStepId: string;
  failuresBefore: number;
  failuresAfter: number;
  appliedEdits: number;
  rolledBack: boolean;
  reason: string;
}

export interface AutoRepairLoopReport {
  repaired: boolean;
  cyclesRun: number;
  initialFailed: number;
  finalPassed: number;
  finalFailed: number;
  rollbacksCount: number;
  finalTestOutput: string;
  history: AutoRepairCycleRecord[];
}

export interface AutoRepairLoopOptions {
  workspaceDir: string;
  testFile: string;
  targetCodeFile?: string;
  initialTestOutput?: string;
  maxCycles?: number;
  tools?: WorkspaceToolEngine;
  providerRouter?: ProviderRouter;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  goal?: string;
  repairHandler?: (
    ctx: AutoRepairAttemptContext
  ) => Promise<AutoRepairProposal> | AutoRepairProposal;
}

/**
 * Parses `node --test` TAP / spec output to extract pass/fail counts, failing test names,
 * assertion error messages, and referenced workspace file paths.
 */
export function parseTestRunnerOutput(
  rawOutput: string,
  commandOk = false
): ParsedTestFailureSummary {
  const passMatch = rawOutput.match(
    /(?:#\s*pass\s+(\d+)|ℹ\s*pass\s+(\d+)|\bpass\s+(\d+))/i
  );
  const failMatch = rawOutput.match(
    /(?:#\s*fail\s+(\d+)|ℹ\s*fail\s+(\d+)|\bfail\s+(\d+))/i
  );

  const failingTests: string[] = [];
  const notOkRegex = /^(?:not ok\s+\d+\s+-\s+|✖\s+)(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = notOkRegex.exec(rawOutput)) !== null) {
    const name = m[1].trim();
    if (!failingTests.includes(name)) {
      failingTests.push(name);
    }
  }

  const errorMessages: string[] = [];
  const lines = rawOutput.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith('error:') ||
      trimmed.startsWith('AssertionError') ||
      trimmed.startsWith('TypeError') ||
      trimmed.startsWith('ReferenceError') ||
      trimmed.startsWith('SyntaxError') ||
      trimmed.includes('Expected values to be')
    ) {
      errorMessages.push(trimmed.slice(0, 200));
    }
  }

  const referencedFiles: string[] = [];
  const fileMatchRegex = /\b([A-Za-z0-9_./-]+\.(?:js|mjs|cjs|ts|tsx))\b/g;
  let fm: RegExpExecArray | null;
  while ((fm = fileMatchRegex.exec(rawOutput)) !== null) {
    const candidate = fm[1].replace(/^\.\//, '');
    if (
      !candidate.startsWith('node:') &&
      !candidate.includes('node_modules') &&
      !referencedFiles.includes(candidate)
    ) {
      referencedFiles.push(candidate);
    }
  }

  const passed = passMatch
    ? Number(passMatch[1] || passMatch[2] || passMatch[3])
    : commandOk
    ? 1
    : 0;
  const failed = failMatch
    ? Number(failMatch[1] || failMatch[2] || failMatch[3])
    : failingTests.length > 0
    ? failingTests.length
    : commandOk
    ? 0
    : 1;

  return {
    passed,
    failed,
    failingTests,
    errorMessages,
    referencedFiles,
  };
}

/**
 * Closed-Loop Auto-Repair Debugger integrating `TESTING_AGENT` and `DEBUGGING_AGENT`:
 * - Parses failing `node --test` output
 * - Captures a pre-repair SHA-256 snapshot before each attempt (max 2 cycles)
 * - Applies surgical `SEARCH/REPLACE` patches (or full file replacements) guarded by `syntaxGate`
 * - Re-runs `node --test`
 * - Automatically rolls back via `restoreSnapshot` if the new failure count is higher than before (or if syntax/patch fails)
 */
export async function runAutoRepairLoop(
  options: AutoRepairLoopOptions
): Promise<AutoRepairLoopReport> {
  const maxCycles = Math.max(1, Math.min(3, options.maxCycles ?? 2));
  const tools =
    options.tools ||
    new WorkspaceToolEngine({ workspaceDir: options.workspaceDir });
  const router = options.providerRouter || sharedProviderRouter;
  const testFile = options.testFile.replace(/^\.\//, '');

  // Run initial test if `initialTestOutput` was not provided
  const isJsOrMjs = testFile.endsWith('.js') || testFile.endsWith('.mjs');
  let currentOutput = options.initialTestOutput ?? '';
  let currentCmdOk = false;
  if (!currentOutput) {
    if (isJsOrMjs) {
      const sbRun = tools.runSandboxedTest(testFile);
      currentOutput = sbRun.combinedOutput;
      currentCmdOk = sbRun.ok;
    } else {
      const initialRun = tools.runCommand({
        cmd: `node --test ${testFile}`,
        cwd: '.',
        agent: 'TESTING_AGENT',
        actionType: 'RUN_TEST',
      });
      currentOutput = initialRun.combinedOutput;
      currentCmdOk = initialRun.ok;
    }
  }

  let parsed = parseTestRunnerOutput(currentOutput, currentCmdOk);
  const initialFailed = parsed.failed;
  const history: AutoRepairCycleRecord[] = [];
  let rollbacksCount = 0;

  if (parsed.failed === 0) {
    return {
      repaired: true,
      cyclesRun: 0,
      initialFailed: 0,
      finalPassed: parsed.passed,
      finalFailed: 0,
      rollbacksCount: 0,
      finalTestOutput: currentOutput,
      history,
    };
  }

  const allWorkspaceFiles = tools.list_files('.');
  const targetCodeFile =
    options.targetCodeFile?.replace(/^\.\//, '') ||
    parsed.referencedFiles.find((f) => f !== testFile) ||
    allWorkspaceFiles.find(
      (f) =>
        f !== testFile &&
        !f.includes('.test.') &&
        (f.endsWith('.js') || f.endsWith('.ts') || f.endsWith('.mjs'))
    ) ||
    testFile;

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    if (parsed.failed === 0) break;

    const failuresBefore = parsed.failed;
    const preRepairSnap = captureSnapshot(options.workspaceDir, {
      label: 'pre-repair',
      agent: 'DEBUGGING_AGENT',
      taskId: `auto-repair-cycle-${cycle}`,
    });

    // Read current workspace files for context
    const fileContents: Record<string, string> = {};
    for (const rel of [targetCodeFile, testFile]) {
      try {
        const r = tools.read_file(rel, {
          agent: 'DEBUGGING_AGENT',
          taskId: `auto-repair-cycle-${cycle}`,
        });
        fileContents[rel] = r.rawContent;
      } catch {
        // ignore missing
      }
    }

    let proposal: AutoRepairProposal | null = null;
    if (options.repairHandler) {
      proposal = await options.repairHandler({
        cycle,
        workspaceDir: options.workspaceDir,
        testFile,
        targetCodeFile,
        parsedFailures: parsed,
        rawTestOutput: currentOutput,
        fileContents,
      });
    } else {
      const llmResp = await router.complete({
        agent: 'DEBUGGING_AGENT',
        systemPrompt: `You are the Debugging Agent (DEBUGGING_AGENT) running in Closed-Loop Auto-Repair mode.
Inspect the failing \`node --test\` output and fix the bug in ${targetCodeFile} using surgical SEARCH/REPLACE edits.
Respond ONLY with valid JSON:
{
  "tldr": "Short summary of bug fix",
  "edits": [
    {
      "path": "${targetCodeFile}",
      "search": "Exact broken lines in ${targetCodeFile}",
      "replace": "Corrected ES Module lines"
    }
  ],
  "files": []
}
Rules:
- Strictly use ES Modules (\`import\` / \`export\`), never CommonJS.`,
        userPrompt: `Goal: ${options.goal || 'Fix failing unit tests'}\nFailing Tests (${
          parsed.failed
        }): ${parsed.failingTests.join(', ') || 'test failure'}\nErrors: ${
          parsed.errorMessages.join(' | ') || currentOutput.slice(0, 800)
        }\n\nCurrent File Contents:\n${Object.entries(fileContents)
          .map(([p, c]) => `--- ${p} ---\n${c}`)
          .join('\n\n')}`,
        preferredProvider: options.preferredProvider || 'auto',
        preferredModel: options.preferredModel,
        expectJson: true,
      });

      const structured: StructuredAgentFileOutput | null =
        parseStructuredAgentJson(llmResp.text);
      if (structured) {
        proposal = {
          tldr: structured.tldr,
          edits: structured.edits,
          files: structured.files,
        };
      }
    }

    let patchSucceeded = true;
    let appliedEdits = 0;
    let failureReason = '';

    if (!proposal || (!proposal.edits?.length && !proposal.files?.length)) {
      patchSucceeded = false;
      failureReason = 'No repair edits or files returned by debugging agent';
    } else {
      if (Array.isArray(proposal.edits) && proposal.edits.length > 0) {
        const editsByPath = new Map<
          string,
          Array<{ search: string; replace: string }>
        >();
        for (const e of proposal.edits) {
          const cleanPath = (e.path || targetCodeFile)
            .replace(/\\/g, '/')
            .replace(/^\.\//, '');
          const list = editsByPath.get(cleanPath) || [];
          list.push({ search: e.search, replace: e.replace });
          editsByPath.set(cleanPath, list);
        }

        for (const [relPath, fileEdits] of editsByPath.entries()) {
          const res = tools.patchFile({
            relPath,
            edits: fileEdits,
            agent: 'DEBUGGING_AGENT',
            taskId: `auto-repair-cycle-${cycle}`,
            assignedWritePaths: [relPath, 'src/**', '*.js', '*.ts', '*.mjs'],
          });
          if (!res.ok) {
            patchSucceeded = false;
            failureReason = res.conflictReason || 'patchFile failed';
            break;
          }
          appliedEdits += res.appliedEditsCount ?? fileEdits.length;
        }
      }

      if (
        patchSucceeded &&
        Array.isArray(proposal.files) &&
        proposal.files.length > 0
      ) {
        for (const f of proposal.files) {
          const cleanPath = (f.path || targetCodeFile)
            .replace(/\\/g, '/')
            .replace(/^\.\//, '');
          const res = tools.writeFile({
            relPath: cleanPath,
            content: f.content,
            agent: 'DEBUGGING_AGENT',
            taskId: `auto-repair-cycle-${cycle}`,
            assignedWritePaths: [cleanPath, 'src/**', '*.js', '*.ts', '*.mjs'],
          });
          if (!res.ok) {
            patchSucceeded = false;
            failureReason = res.conflictReason || 'writeFile failed';
            break;
          }
          appliedEdits += 1;
        }
      }
    }

    if (!patchSucceeded) {
      restoreSnapshot(options.workspaceDir, preRepairSnap.stepId);
      rollbacksCount += 1;
      history.push({
        cycle,
        snapshotStepId: preRepairSnap.stepId,
        failuresBefore,
        failuresAfter: failuresBefore,
        appliedEdits: 0,
        rolledBack: true,
        reason: `Repair patch rejected (${failureReason}); rolled back to ${preRepairSnap.stepId}`,
      });
      continue;
    }

    // Re-run `node --test` after applying repair (using Node Permission Micro-Sandbox for .js/.mjs)
    const retestRun = isJsOrMjs
      ? tools.runSandboxedTest(testFile)
      : tools.runCommand({
          cmd: `node --test ${testFile}`,
          cwd: '.',
          agent: 'TESTING_AGENT',
          actionType: 'RUN_TEST',
        });
    const retestParsed = parseTestRunnerOutput(
      retestRun.combinedOutput,
      retestRun.ok
    );

    // If new failure count is HIGHER than before (or test runner crashed with 0 passed & non-zero exit),
    // automatically roll back to preRepairSnap!
    const regressed =
      retestParsed.failed > failuresBefore ||
      (!retestRun.ok &&
        retestParsed.passed === 0 &&
        retestParsed.failed >= failuresBefore &&
        parsed.passed > 0);

    if (regressed) {
      restoreSnapshot(options.workspaceDir, preRepairSnap.stepId);
      rollbacksCount += 1;
      history.push({
        cycle,
        snapshotStepId: preRepairSnap.stepId,
        failuresBefore,
        failuresAfter: retestParsed.failed,
        appliedEdits,
        rolledBack: true,
        reason: `Safety rollback triggered: test failures increased from ${failuresBefore} to ${retestParsed.failed} (restored ${preRepairSnap.stepId})`,
      });
      // Re-verify baseline state after rollback
      continue;
    }

    currentOutput = retestRun.combinedOutput;
    parsed = retestParsed;
    history.push({
      cycle,
      snapshotStepId: preRepairSnap.stepId,
      failuresBefore,
      failuresAfter: parsed.failed,
      appliedEdits,
      rolledBack: false,
      reason:
        parsed.failed === 0
          ? `All ${parsed.passed} tests passing after cycle ${cycle}`
          : `Reduced failures from ${failuresBefore} to ${parsed.failed}`,
    });

    if (parsed.failed === 0) {
      break;
    }
  }

  return {
    repaired: parsed.failed === 0,
    cyclesRun: history.length,
    initialFailed,
    finalPassed: parsed.passed,
    finalFailed: parsed.failed,
    rollbacksCount,
    finalTestOutput: currentOutput,
    history,
  };
}

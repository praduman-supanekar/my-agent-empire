import type { BusMessage } from '../types/empire';
import { redactSecrets } from '../security/riskGate';

export interface CompactionOptions {
  maxTokens?: number;
  keepRecentCount?: number;
  goal?: string;
}

export function estimateMessageTokens(msg: BusMessage): number {
  const chars =
    (msg.type?.length || 0) +
    (msg.fromAgent?.length || 0) +
    (msg.toAgent?.length || 0) +
    (msg.taskId?.length || 0) +
    (msg.tldr?.length || 0) +
    (msg.body?.length || 0) +
    24;
  return Math.ceil(chars / 4);
}

export function estimateTotalTokens(messages: BusMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageTokens(m);
  }
  return total;
}

function extractFilesTouched(messages: BusMessage[]): string[] {
  const files = new Set<string>();
  const regex =
    /\b([A-Za-z0-9_./-]+\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|py|rs))\b/g;
  for (const msg of messages) {
    const combined = `${msg.tldr} ${msg.body}`;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(combined)) !== null) {
      const clean = m[1].replace(/^\.\//, '');
      if (!clean.startsWith('node:')) {
        files.add(clean);
      }
    }
  }
  return Array.from(files).slice(0, 12);
}

function buildCompactedProgressSummary(
  olderMessages: BusMessage[],
  goalOverride?: string,
  maxSummaryChars = 1200
): BusMessage {
  const inferredGoalMsg = olderMessages.find(
    (m) => m.type === 'TASK_ASSIGN' && m.fromAgent === 'MAIN_COORDINATOR'
  );
  const goalText = redactSecrets(
    goalOverride ||
      inferredGoalMsg?.tldr ||
      olderMessages[0]?.tldr ||
      'Execute 7-agent workspace orchestration goal'
  ).slice(0, 160);

  const completedTasks = olderMessages
    .filter((m) => m.type === 'RESULT')
    .map((m) => `${m.taskId || m.fromAgent}: ${m.tldr.slice(0, 70)}`)
    .slice(0, 6);

  const activeDecisions = olderMessages
    .filter((m) => m.type === 'TASK_ASSIGN' || m.type === 'PROGRESS')
    .map((m) => `${m.fromAgent}: ${m.tldr.slice(0, 70)}`)
    .slice(0, 5);

  const filesTouched = extractFilesTouched(olderMessages);

  const blockers = olderMessages
    .filter((m) => m.type === 'BLOCKER' || m.type === 'FILE_CONFLICT')
    .map((m) => `[${m.type}] ${m.tldr.slice(0, 80)}`)
    .slice(0, 4);

  const rawBody = [
    `Goal: ${goalText}`,
    `Completed Tasks: ${
      completedTasks.length > 0 ? completedTasks.join(' | ') : 'None yet'
    }`,
    `Active Decisions: ${
      activeDecisions.length > 0
        ? activeDecisions.join(' | ')
        : 'Standard 7-agent DAG'
    }`,
    `Files Touched: ${
      filesTouched.length > 0 ? filesTouched.join(', ') : 'None yet'
    }`,
    `Blockers: ${blockers.length > 0 ? blockers.join(' | ') : 'None'}`,
  ]
    .join('\n')
    .slice(0, Math.max(120, maxSummaryChars));

  return {
    id: `msg-compacted-${Date.now()}`,
    timestamp: new Date().toISOString(),
    type: 'PROGRESS',
    fromAgent: 'MAIN_COORDINATOR',
    toAgent: 'ALL',
    tldr: `Compacted ${olderMessages.length} older messages into structured context summary.`,
    body: redactSecrets(rawBody),
  };
}

/**
 * Pi-style token-budget context compaction (`earendil-works/pi` inspired):
 * - Estimates tokens (~4 chars/token). If total tokens <= `maxTokens` (default 6000), returns `messages` unchanged.
 * - Otherwise walks backwards preserving the newest `keepRecentCount` (default 6) messages,
 *   NEVER splitting a `TASK_ASSIGN` / `RESULT` pair or `FILE_CONFLICT` alert from its context,
 *   and summarizes older entries into a single compact `PROGRESS` summary entry
 *   (`Goal`, `Completed Tasks`, `Active Decisions`, `Files Touched`, `Blockers`).
 */
export function compactMessageHistory(
  messages: BusMessage[],
  options?: CompactionOptions
): BusMessage[] {
  const maxTokens = Math.max(80, options?.maxTokens ?? 6000);
  const keepRecentCount = Math.max(1, options?.keepRecentCount ?? 6);

  if (!Array.isArray(messages) || messages.length === 0) {
    return [];
  }

  if (estimateTotalTokens(messages) <= maxTokens) {
    return messages;
  }

  // Walk backwards from the newest messages at the end of the array
  let cutIndex = Math.max(1, messages.length - keepRecentCount);

  // Never split a TASK_ASSIGN / RESULT pair or a FILE_CONFLICT alert from its preceding context
  while (cutIndex > 1) {
    const firstKept = messages[cutIndex];
    const prevMsg = messages[cutIndex - 1];

    const isSplitTaskResultPair =
      firstKept.type === 'RESULT' &&
      (prevMsg.type === 'TASK_ASSIGN' ||
        (Boolean(firstKept.taskId) && prevMsg.taskId === firstKept.taskId));

    const isSplitConflictContext =
      firstKept.type === 'FILE_CONFLICT' ||
      prevMsg.type === 'FILE_CONFLICT' ||
      (Boolean(firstKept.taskId) &&
        prevMsg.type === 'TASK_ASSIGN' &&
        prevMsg.taskId === firstKept.taskId);

    if (isSplitTaskResultPair || isSplitConflictContext) {
      cutIndex -= 1;
    } else {
      break;
    }
  }

  // Also ensure that if any kept RESULT or FILE_CONFLICT has a matching TASK_ASSIGN immediately before cutIndex, we keep it paired
  let olderSlice = messages.slice(0, cutIndex);
  let recentSlice = messages.slice(cutIndex);

  for (let i = 0; i < recentSlice.length; i++) {
    const msg = recentSlice[i];
    if (
      (msg.type === 'RESULT' || msg.type === 'FILE_CONFLICT') &&
      msg.taskId
    ) {
      const hasAssignInRecent = recentSlice.some(
        (r) => r.type === 'TASK_ASSIGN' && r.taskId === msg.taskId
      );
      if (!hasAssignInRecent) {
        const assignIdxInOlder = olderSlice.findIndex(
          (o) => o.type === 'TASK_ASSIGN' && o.taskId === msg.taskId
        );
        if (assignIdxInOlder !== -1 && olderSlice.length > 1) {
          const [pairedAssign] = olderSlice.splice(assignIdxInOlder, 1);
          recentSlice.unshift(pairedAssign);
          i += 1;
        }
      }
    }
  }

  let summaryMsg = buildCompactedProgressSummary(olderSlice, options?.goal);
  let result = [summaryMsg, ...recentSlice];

  // If maxTokens is very tight, shrink older recent groups (never splitting a TASK_ASSIGN/RESULT pair)
  // and trim summary body so total tokens strictly respect `maxTokens`
  while (estimateTotalTokens(result) > maxTokens && recentSlice.length > 2) {
    const firstRecent = recentSlice[0];
    if (
      firstRecent.type === 'TASK_ASSIGN' &&
      firstRecent.taskId &&
      recentSlice[1]?.taskId === firstRecent.taskId
    ) {
      if (recentSlice.length <= 2) break;
      olderSlice.push(recentSlice.shift()!, recentSlice.shift()!);
    } else {
      olderSlice.push(recentSlice.shift()!);
    }
    summaryMsg = buildCompactedProgressSummary(
      olderSlice,
      options?.goal,
      Math.max(120, (maxTokens - estimateTotalTokens(recentSlice)) * 3)
    );
    result = [summaryMsg, ...recentSlice];
  }

  // Final strict token cap guard on the summary message if still slightly over maxTokens
  const recentTokens = estimateTotalTokens(recentSlice);
  const remainingTokenBudget = Math.max(24, maxTokens - recentTokens);
  if (estimateMessageTokens(summaryMsg) > remainingTokenBudget) {
    const allowedBodyChars = Math.max(
      40,
      remainingTokenBudget * 4 - (summaryMsg.tldr.length + 48)
    );
    summaryMsg = {
      ...summaryMsg,
      tldr: summaryMsg.tldr.slice(
        0,
        Math.max(24, Math.min(summaryMsg.tldr.length, remainingTokenBudget * 2))
      ),
      body: summaryMsg.body.slice(0, allowedBodyChars),
    };
    result = [summaryMsg, ...recentSlice];
  }

  return result;
}

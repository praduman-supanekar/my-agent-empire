export interface SurgicalPatchEdit {
  search: string;
  replace: string;
}

export interface SurgicalPatchResult {
  ok: boolean;
  content?: string;
  appliedCount: number;
  error?: string;
}

function countExactOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

/**
 * Applies surgical SEARCH/REPLACE edits to `originalContent`.
 * Strategy:
 * 1. Exact substring match first (must match uniquely once).
 * 2. If not found, line-trimmed whitespace-normalized fallback (must match uniquely once).
 * 3. Rejects missing or ambiguous (multiple occurrence) `search` blocks cleanly without corrupting the file.
 */
export function applySurgicalPatch(
  originalContent: string,
  edits: SurgicalPatchEdit[]
): SurgicalPatchResult {
  if (!Array.isArray(edits) || edits.length === 0) {
    return {
      ok: false,
      appliedCount: 0,
      error: 'No surgical patch edits provided',
    };
  }

  let workingContent = originalContent;
  let appliedCount = 0;

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (!edit || typeof edit.search !== 'string' || edit.search.length === 0) {
      return {
        ok: false,
        appliedCount,
        error: `Edit #${i + 1} has an empty search block`,
      };
    }
    if (typeof edit.replace !== 'string') {
      return {
        ok: false,
        appliedCount,
        error: `Edit #${i + 1} has an invalid replace block`,
      };
    }

    // 1. Exact match check
    const exactCount = countExactOccurrences(workingContent, edit.search);
    if (exactCount > 1) {
      return {
        ok: false,
        appliedCount,
        error: `Ambiguous surgical patch in edit #${i + 1}: search block matched ${exactCount} occurrences (must be unique)`,
      };
    }

    if (exactCount === 1) {
      const idx = workingContent.indexOf(edit.search);
      workingContent =
        workingContent.slice(0, idx) +
        edit.replace +
        workingContent.slice(idx + edit.search.length);
      appliedCount += 1;
      continue;
    }

    // 2. Line-trimmed whitespace-normalized fallback
    const normalizeLine = (line: string) =>
      line.trim().replace(/\s+/g, ' ');

    const contentLines = workingContent.split(/\r?\n/);
    const searchLines = edit.search
      .replace(/\r\n/g, '\n')
      .replace(/^\n+|\n+$/g, '')
      .split('\n');

    if (searchLines.length === 0 || (searchLines.length === 1 && !searchLines[0].trim())) {
      return {
        ok: false,
        appliedCount,
        error: `Edit #${i + 1} search block contains only whitespace`,
      };
    }

    const normalizedSearch = searchLines.map(normalizeLine);
    const matchingStartIndices: number[] = [];

    for (
      let lineIdx = 0;
      lineIdx <= contentLines.length - normalizedSearch.length;
      lineIdx++
    ) {
      let windowMatches = true;
      for (let offset = 0; offset < normalizedSearch.length; offset++) {
        if (
          normalizeLine(contentLines[lineIdx + offset]) !==
          normalizedSearch[offset]
        ) {
          windowMatches = false;
          break;
        }
      }
      if (windowMatches) {
        matchingStartIndices.push(lineIdx);
      }
    }

    if (matchingStartIndices.length === 0) {
      return {
        ok: false,
        appliedCount,
        error: `Missing surgical patch in edit #${i + 1}: search block not found in target file`,
      };
    }

    if (matchingStartIndices.length > 1) {
      return {
        ok: false,
        appliedCount,
        error: `Ambiguous surgical patch in edit #${i + 1}: normalized search block matched ${matchingStartIndices.length} locations`,
      };
    }

    const startLine = matchingStartIndices[0];
    const replacementLines = edit.replace.replace(/\r\n/g, '\n').split('\n');
    contentLines.splice(
      startLine,
      normalizedSearch.length,
      ...replacementLines
    );
    workingContent = contentLines.join('\n');
    appliedCount += 1;
  }

  return {
    ok: true,
    content: workingContent,
    appliedCount,
  };
}

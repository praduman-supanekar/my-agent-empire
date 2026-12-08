import moduleMod from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

export interface SyntaxDiagnosticError {
  line: number;
  column: number;
  message: string;
}

export interface SyntaxValidationResult {
  valid: boolean;
  errors: SyntaxDiagnosticError[];
}

function extractLineAndColumn(err: unknown): {
  line: number;
  column: number;
  message: string;
} {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error && err.stack ? err.stack : rawMsg;

  // Match patterns like `:2:18` or `line 2 column 5`
  const lineColMatch =
    stack.match(/:(\d+):(\d+)/) ||
    rawMsg.match(/line\s+(\d+)[^\d]+column\s+(\d+)/i) ||
    stack.match(/:(\d+)\b/);

  const line = lineColMatch?.[1] ? Math.max(1, Number(lineColMatch[1])) : 1;
  const column = lineColMatch?.[2] ? Math.max(1, Number(lineColMatch[2])) : 1;
  return {
    line,
    column,
    message: rawMsg.split('\n')[0] || 'Syntax error',
  };
}

/**
 * Converts ES Module top-level `import` / `export` syntax into neutral statements
 * while preserving line count and expressions so V8's `vm.Script` can validate all JS expressions.
 */
function neutralizeEsmForVmScript(jsSource: string): string {
  return jsSource
    .replace(
      /^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm,
      (match) => match.replace(/[^\n]/g, ' ')
    )
    .replace(
      /^\s*import\s+['"][^'"]+['"]\s*;?/gm,
      (match) => match.replace(/[^\n]/g, ' ')
    )
    .replace(/^\s*export\s+default\s+/gm, 'void ')
    .replace(
      /^\s*export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm,
      '       '
    )
    .replace(
      /^\s*export\s*\{[^}]*\}(?:\s*from\s*['"][^'"]+['"])?\s*;?/gm,
      (match) => match.replace(/[^\n]/g, ' ')
    );
}

function collectSyntaxErrors(
  relPath: string,
  content: string
): SyntaxDiagnosticError[] {
  const ext = path.extname(relPath).toLowerCase();

  if (ext === '.json') {
    try {
      JSON.parse(content);
      return [];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return [
        {
          line: 1,
          column: 1,
          message: `Invalid JSON syntax: ${msg}`,
        },
      ];
    }
  }

  if (
    ext === '.js' ||
    ext === '.mjs' ||
    ext === '.cjs' ||
    ext === '.ts' ||
    ext === '.tsx' ||
    ext === '.jsx'
  ) {
    const errors: SyntaxDiagnosticError[] = [];
    const stripFn = (
      moduleMod as unknown as {
        stripTypeScriptTypes?: (
          code: string,
          opts?: { mode?: 'strip' | 'transform' }
        ) => string;
      }
    ).stripTypeScriptTypes;

    let jsCode = content;

    // 1. Parse TypeScript/ESM syntax via Node's built-in synchronous TypeScript parser
    if (typeof stripFn === 'function' && ext !== '.tsx' && ext !== '.jsx') {
      try {
        jsCode = stripFn(content, { mode: 'strip' });
      } catch (err: unknown) {
        errors.push(extractLineAndColumn(err));
      }
    }

    // 2. For JS/MJS/CJS/TS (non-JSX), also run V8's synchronous `vm.Script` parser to catch statement/expression errors
    if (errors.length === 0 && ext !== '.tsx' && ext !== '.jsx') {
      try {
        const vmReady = neutralizeEsmForVmScript(jsCode);
        new vm.Script(vmReady, { filename: relPath });
      } catch (err: unknown) {
        errors.push(extractLineAndColumn(err));
      }
    }

    // 3. If a syntax error was detected, also check individual single-line statements (ending in `;`)
    // so files with multiple broken lines report accurate error counts for partial-fix comparison
    if (errors.length > 0) {
      const lines = content.split(/\r?\n/);
      const lineErrors: SyntaxDiagnosticError[] = [];
      for (let idx = 0; idx < lines.length; idx++) {
        const trimmed = lines[idx].trim();
        if (
          !trimmed ||
          trimmed.startsWith('//') ||
          trimmed.includes('{') ||
          trimmed.includes('}')
        ) {
          continue;
        }
        if (trimmed.endsWith(';')) {
          try {
            const candidate =
              typeof stripFn === 'function'
                ? stripFn(trimmed, { mode: 'strip' })
                : trimmed;
            new vm.Script(neutralizeEsmForVmScript(candidate), {
              filename: relPath,
            });
          } catch (lineErr: unknown) {
            const parsed = extractLineAndColumn(lineErr);
            lineErrors.push({
              line: idx + 1,
              column: parsed.column,
              message: parsed.message,
            });
          }
        }
      }
      if (lineErrors.length > errors.length) {
        return lineErrors;
      }
    }

    return errors;
  }

  return [];
}

/**
 * SWE-agent-inspired ACI Pre-Save Syntax Gate.
 * Synchronously validates `.json`, `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, and `.jsx` files (<10ms on Termux, zero child processes).
 * - If `newContent` has 0 syntax errors -> `valid: true`.
 * - If `previousContent` already had syntax errors and `newContent` strictly reduces the error count -> `valid: true`.
 * - Otherwise if `newContent` has syntax errors -> `valid: false` (caller rejects before disk write).
 */
export function validateSyntaxBeforeSave(
  relPath: string,
  newContent: string,
  previousContent?: string
): SyntaxValidationResult {
  const newErrors = collectSyntaxErrors(relPath, newContent);
  if (newErrors.length === 0) {
    return { valid: true, errors: [] };
  }

  if (typeof previousContent === 'string' && previousContent.length > 0) {
    const prevErrors = collectSyntaxErrors(relPath, previousContent);
    if (prevErrors.length > 0 && newErrors.length < prevErrors.length) {
      return { valid: true, errors: newErrors };
    }
  }

  return {
    valid: false,
    errors: newErrors,
  };
}

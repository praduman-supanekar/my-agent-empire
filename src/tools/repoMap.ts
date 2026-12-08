import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets, resolveWorkspaceJail } from '../security/riskGate';

export interface RepoSymbol {
  kind: string;
  name: string;
  line: number;
  signature: string;
}

export interface RepoMapResult {
  mapText: string;
  fileCount: number;
  symbolCount: number;
  estimatedTokens: number;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.pocket-swarm',
  'dist',
  'build',
  'coverage',
  '.playwright-cli',
]);

const SUPPORTED_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.rs',
]);

function extractFileSymbols(relPath: string, content: string): RepoSymbol[] {
  const ext = path.extname(relPath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const symbols: RepoSymbol[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#') || line.startsWith('*')) {
      continue;
    }

    if (
      ext === '.js' ||
      ext === '.mjs' ||
      ext === '.cjs' ||
      ext === '.ts' ||
      ext === '.tsx' ||
      ext === '.jsx'
    ) {
      // JS / TS symbol patterns: export function, function, class, interface, type, export const
      const patterns: Array<{ kind: string; regex: RegExp }> = [
        {
          kind: 'export function',
          regex: /^export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
        },
        {
          kind: 'function',
          regex: /^(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
        },
        {
          kind: 'class',
          regex: /^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_$]+)/,
        },
        {
          kind: 'interface',
          regex: /^(?:export\s+)?interface\s+([A-Za-z0-9_$]+)/,
        },
        {
          kind: 'type',
          regex: /^(?:export\s+)?type\s+([A-Za-z0-9_$]+)\s*[=<]/,
        },
        {
          kind: 'export const',
          regex: /^export\s+const\s+([A-Za-z0-9_$]+)/,
        },
      ];

      for (const p of patterns) {
        const m = line.match(p.regex);
        if (m && m[1]) {
          const cleanSig = line
            .replace(/\{[\s\S]*$/, '')
            .replace(/=[\s\S]*$/, '')
            .trim()
            .slice(0, 90);
          symbols.push({
            kind: p.kind,
            name: m[1],
            line: i + 1,
            signature: cleanSig,
          });
          break;
        }
      }
    } else if (ext === '.py') {
      // Python: def, class
      const pyMatch =
        line.match(/^(?:async\s+)?(def)\s+([A-Za-z0-9_]+)/) ||
        line.match(/^(class)\s+([A-Za-z0-9_]+)/);
      if (pyMatch && pyMatch[1] && pyMatch[2]) {
        symbols.push({
          kind: pyMatch[1],
          name: pyMatch[2],
          line: i + 1,
          signature: line.replace(/:[\s\S]*$/, '').trim().slice(0, 90),
        });
      }
    } else if (ext === '.rs') {
      // Rust: fn, struct, enum
      const rsMatch = line.match(
        /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum)\s+([A-Za-z0-9_]+)/
      );
      if (rsMatch && rsMatch[1] && rsMatch[2]) {
        symbols.push({
          kind: rsMatch[1],
          name: rsMatch[2],
          line: i + 1,
          signature: line.replace(/\{[\s\S]*$/, '').trim().slice(0, 90),
        });
      }
    }
  }

  return symbols;
}

/**
 * Generates an Aider-inspired zero-compile symbol repository map inside the workspace jail,
 * ranking files by cross-file import/symbol reference frequency and capping output at `maxTokens`.
 */
export function generateRepoMap(
  workspaceDir: string,
  options?: { maxTokens?: number }
): RepoMapResult {
  const maxTokens = Math.max(32, options?.maxTokens ?? 1000);
  const maxChars = maxTokens * 4;
  const resolvedRoot = path.resolve(workspaceDir);

  if (!fs.existsSync(resolvedRoot)) {
    return {
      mapText: '',
      fileCount: 0,
      symbolCount: 0,
      estimatedTokens: 0,
    };
  }

  const baseReal = fs.realpathSync(resolvedRoot);
  const relFiles: string[] = [];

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
        relFiles.push(rel);
      }
    }
  };

  walk(baseReal);
  relFiles.sort();

  const fileContents = new Map<string, string>();
  const fileSymbols = new Map<string, RepoSymbol[]>();
  let totalSymbols = 0;

  for (const relFile of relFiles) {
    try {
      const fullPath = path.join(baseReal, relFile);
      const stat = fs.statSync(fullPath);
      if (stat.size > 128 * 1024) continue;
      const buf = fs.readFileSync(fullPath);
      if (buf.includes(0)) continue; // skip binary files
      const content = redactSecrets(buf.toString('utf8'));
      fileContents.set(relFile, content);

      const ext = path.extname(relFile).toLowerCase();
      if (SUPPORTED_EXTENSIONS.has(ext)) {
        const syms = extractFileSymbols(relFile, content);
        fileSymbols.set(relFile, syms);
        totalSymbols += syms.length;
      } else {
        fileSymbols.set(relFile, []);
      }
    } catch {
      continue;
    }
  }

  // Compute cross-file import & symbol reference score for ranking
  const refScores = new Map<string, number>();
  for (const relFile of fileContents.keys()) {
    const baseNameNoExt = path
      .basename(relFile, path.extname(relFile))
      .toLowerCase();
    const syms = fileSymbols.get(relFile) || [];
    let score = syms.length;

    for (const [otherFile, otherContent] of fileContents.entries()) {
      if (otherFile === relFile) continue;
      if (
        baseNameNoExt &&
        baseNameNoExt !== 'index' &&
        otherContent.toLowerCase().includes(baseNameNoExt)
      ) {
        score += 3;
      }
      for (const sym of syms) {
        if (sym.name.length >= 3 && otherContent.includes(sym.name)) {
          score += 2;
        }
      }
    }
    refScores.set(relFile, score);
  }

  const rankedFiles = Array.from(fileContents.keys()).sort((a, b) => {
    const diff = (refScores.get(b) || 0) - (refScores.get(a) || 0);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const outputLines: string[] = [];
  let currentChars = 0;

  for (const relFile of rankedFiles) {
    const syms = fileSymbols.get(relFile) || [];
    const header = `${relFile}:`;
    if (currentChars + header.length + 1 > maxChars) {
      break;
    }
    outputLines.push(header);
    currentChars += header.length + 1;

    for (const sym of syms) {
      const symLine = `  L${sym.line}: ${sym.signature}`;
      if (currentChars + symLine.length + 1 > maxChars) {
        break;
      }
      outputLines.push(symLine);
      currentChars += symLine.length + 1;
    }
  }

  let mapText = outputLines.join('\n');
  if (mapText.length > maxChars) {
    mapText = mapText.slice(0, maxChars);
  }
  const estimatedTokens = Math.min(
    maxTokens,
    Math.ceil(mapText.length / 4)
  );

  return {
    mapText,
    fileCount: fileContents.size,
    symbolCount: totalSymbols,
    estimatedTokens,
  };
}

import React from 'react';
import { CheckCircle2, Play, Terminal, XCircle } from 'lucide-react';
import type { SelfTestSuiteReport } from '../diagnostics';

interface DiagnosticsPanelProps {
  report: SelfTestSuiteReport | null;
  running: boolean;
  onRunDiagnostics: () => Promise<void>;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  report,
  running,
  onRunDiagnostics,
}) => {
  return (
    <div className="space-y-6">
      <section
        aria-labelledby="diagnostics-heading"
        className="border border-slate-800 bg-slate-900 rounded-lg p-4 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2
              id="diagnostics-heading"
              className="text-lg font-semibold text-slate-100"
            >
              Automated Verification &amp; Self-Diagnostics (/api/self-test)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Executes live checks across the 7-agent DAG, SHA-256 optimistic locking, 4-tier Risk Gate, provider failover, and secret redaction.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={onRunDiagnostics}
            className="flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>
              {running ? 'Running Verification Suite...' : 'Run Diagnostics & Tests'}
            </span>
          </button>
        </div>

        {report && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums bg-slate-950 p-3 rounded border border-slate-800">
              <div className="flex items-center gap-2">
                <span
                  className={
                    report.allPassed
                      ? 'text-emerald-400 font-semibold'
                      : 'text-red-400 font-semibold'
                  }
                >
                  {report.allPassed ? 'ALL CHECKS PASSED' : 'FAILURES DETECTED'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-slate-300">
                  {report.passedChecks} / {report.totalChecks} Checks Passed
                </span>
              </div>
              <div className="text-slate-400">
                Total Duration: {report.totalDurationMs}ms · Timestamp:{' '}
                {new Date(report.timestamp).toLocaleTimeString()}
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-950">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                    <th className="py-2.5 px-4">Verification Check</th>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4">Result</th>
                    <th className="py-2.5 px-4 text-right">Duration</th>
                    <th className="py-2.5 px-4">Diagnostic Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-xs">
                  {report.checks.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-900/70">
                      <td className="py-3 px-4 font-semibold text-slate-100">
                        {c.name}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                        {c.category}
                      </td>
                      <td className="py-3 px-4 font-mono whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            c.passed ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {c.passed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span>{c.passed ? 'PASS' : 'FAIL'}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {c.durationMs}ms
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {c.details}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Headless Termux CLI Usage Reference */}
      <section
        aria-labelledby="termux-cli-heading"
        className="border border-slate-800 bg-slate-900 rounded-lg p-4 space-y-2"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Terminal className="w-4 h-4 text-blue-400 shrink-0" />
          <h3 id="termux-cli-heading">
            Termux Headless CLI Entrypoint (cli.mjs) &amp; GitHub Actions CI
          </h3>
        </div>
        <p className="text-xs text-slate-400">
          Run the exact same 7-agent orchestrator headlessly on ARM64 Android Termux (6 GB RAM, Node.js LTS) without opening a browser:
        </p>
        <pre className="text-xs font-mono text-slate-300 bg-slate-950 p-3 rounded border border-slate-800 overflow-x-auto">
{`# Run headless 7-agent goal in Termux:
node cli.mjs --goal "Implement token-bucket rate limiter"

# Run built-in Node test runner suite (6 core test suites):
npm test

# Inspect crash-resumable ./data/state.json status:
node cli.mjs --status`}
        </pre>
      </section>
    </div>
  );
};

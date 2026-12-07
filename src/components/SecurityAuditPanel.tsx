import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type {
  AgentRole,
  AuditLogEntry,
  ProposedActionType,
  RiskEvaluation,
} from '../types/empire';

interface SecurityAuditPanelProps {
  auditLog: AuditLogEntry[];
}

export const SecurityAuditPanel: React.FC<SecurityAuditPanelProps> = ({
  auditLog,
}) => {
  const [simAgent, setSimAgent] = useState<AgentRole>('CODING_AGENT');
  const [simActionType, setSimActionType] =
    useState<ProposedActionType>('READ_FILE');
  const [simTarget, setSimTarget] = useState<string>('.env');
  const [evalResult, setEvalResult] = useState<RiskEvaluation | null>(null);
  const [evaluating, setEvaluating] = useState(false);

  const handleEvaluateRisk = async (e: React.FormEvent) => {
    e.preventDefault();
    setEvaluating(true);
    try {
      const res = await fetch('/api/security/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agent: simAgent,
          action: {
            type: simActionType,
            targetPath:
              simActionType !== 'SHELL_CMD' && simActionType !== 'RUN_TEST'
                ? simTarget
                : undefined,
            command:
              simActionType === 'SHELL_CMD' || simActionType === 'RUN_TEST'
                ? simTarget
                : undefined,
          },
          assignedReadPaths: ['src/**'],
          assignedWritePaths: ['src/core/module.ts'],
        }),
      });
      const data = (await res.json()) as { evaluation: RiskEvaluation };
      setEvalResult(data.evaluation);
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Interactive 4-Tier Risk Gate Probe */}
      <section
        aria-labelledby="risk-probe-heading"
        className="border border-slate-800 bg-slate-900 rounded-lg p-4 space-y-4"
      >
        <div>
          <h2
            id="risk-probe-heading"
            className="text-base font-semibold text-slate-100 flex items-center gap-2"
          >
            <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" />
            <span>Deterministic 4-Tier Command &amp; Action Risk Gate Probe</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Test any path or command against Tier 0 (Safe), Tier 1 (Low), Tier 2 (Owner Approval), and Tier 3 (Catastrophic Hard-Block).
          </p>
        </div>

        <form
          onSubmit={handleEvaluateRisk}
          className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
        >
          <div>
            <label
              htmlFor="risk-agent-select"
              className="block text-xs font-medium text-slate-300 mb-1"
            >
              Agent Role
            </label>
            <select
              id="risk-agent-select"
              value={simAgent}
              onChange={(e) => setSimAgent(e.target.value as AgentRole)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-950 border border-slate-800 rounded-md text-slate-100"
            >
              <option value="CODING_AGENT">CODING_AGENT</option>
              <option value="RESEARCH_AGENT">RESEARCH_AGENT (READ-ONLY)</option>
              <option value="DEBUGGING_AGENT">DEBUGGING_AGENT</option>
              <option value="TESTING_AGENT">TESTING_AGENT</option>
              <option value="SECURITY_AUDIT_AGENT">
                SECURITY_AUDIT_AGENT (READ-ONLY)
              </option>
              <option value="DOCUMENTATION_AGENT">
                DOCUMENTATION_AGENT (*.md only)
              </option>
            </select>
          </div>

          <div>
            <label
              htmlFor="risk-action-select"
              className="block text-xs font-medium text-slate-300 mb-1"
            >
              Action Type
            </label>
            <select
              id="risk-action-select"
              value={simActionType}
              onChange={(e) =>
                setSimActionType(e.target.value as ProposedActionType)
              }
              className="w-full px-3 py-2 text-xs font-mono bg-slate-950 border border-slate-800 rounded-md text-slate-100"
            >
              <option value="READ_FILE">READ_FILE</option>
              <option value="WRITE_FILE">WRITE_FILE</option>
              <option value="DELETE_FILE">DELETE_FILE</option>
              <option value="RUN_TEST">RUN_TEST</option>
              <option value="SHELL_CMD">SHELL_CMD</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="risk-target-input"
              className="block text-xs font-medium text-slate-300 mb-1"
            >
              Target File Path or Command
            </label>
            <input
              id="risk-target-input"
              type="text"
              value={simTarget}
              onChange={(e) => setSimTarget(e.target.value)}
              placeholder="e.g. .env, ~/.termux, src/core/module.ts, git push"
              className="w-full px-3 py-2 text-xs font-mono bg-slate-950 border border-slate-800 rounded-md text-slate-100"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={evaluating}
              className="w-full px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Evaluate Risk Gate
            </button>
          </div>
        </form>

        {evalResult && (
          <div className="p-3 rounded-md bg-slate-950 border border-slate-800 text-xs font-mono space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-200">
                Classification: {evalResult.tierLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  evalResult.decision === 'HARD_BLOCK'
                    ? 'text-red-400 font-semibold'
                    : evalResult.decision === 'PAUSE_FOR_OWNER'
                    ? 'text-amber-400 font-semibold'
                    : 'text-emerald-400 font-semibold'
                }
              >
                Decision: {evalResult.decision}
              </span>
            </div>
            <div className="text-slate-300">Reason: {evalResult.reason}</div>
          </div>
        )}
      </section>

      {/* Immutable Audit Log Viewer */}
      <section aria-labelledby="audit-log-heading" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
          <h2
            id="audit-log-heading"
            className="text-lg font-semibold text-slate-100"
          >
            Immutable Security Audit Log ({auditLog.length} Entries)
          </h2>
          <span className="text-xs text-slate-400 font-mono">
            Secrets automatically masked as [REDACTED_SECRET]
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-900">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Agent &amp; Task</th>
                <th className="py-2.5 px-4">Action &amp; Target</th>
                <th className="py-2.5 px-4">Risk Tier &amp; Gate Decision</th>
                <th className="py-2.5 px-4">Audit Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-xs font-mono">
              {auditLog.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 px-4 text-center text-slate-400"
                  >
                    Audit log is empty. Execute a DAG run to record action evaluations.
                  </td>
                </tr>
              ) : (
                auditLog.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 whitespace-nowrap text-slate-400 tabular-nums">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap text-slate-200">
                      {entry.agent}{' '}
                      {entry.taskId ? `(${entry.taskId})` : ''}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {entry.actionType}: {entry.target}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap tabular-nums">
                      <span
                        className={
                          entry.decision === 'HARD_BLOCK' ||
                          entry.decision === 'OWNER_DENIED'
                            ? 'text-red-400 font-semibold'
                            : entry.decision === 'PAUSE_FOR_OWNER'
                            ? 'text-amber-400 font-semibold'
                            : 'text-emerald-400 font-semibold'
                        }
                      >
                        Tier {entry.tier} · {entry.decision}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {entry.reason}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

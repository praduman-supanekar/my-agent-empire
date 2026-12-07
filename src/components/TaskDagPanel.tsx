import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, Lock, ShieldAlert, XCircle } from 'lucide-react';
import type {
  FileClaim,
  OwnerApprovalRequest,
  TaskNode,
} from '../types/empire';

interface TaskDagPanelProps {
  tasks: TaskNode[];
  fileClaims: Record<string, FileClaim>;
  pendingApprovals: OwnerApprovalRequest[];
  finalReport?: string;
  onResolveApproval: (approvalId: string, decision: 'APPROVE' | 'DENY') => Promise<void>;
  onTriggerScenario: (mode: 'TIER2_APPROVAL' | 'FILE_CONFLICT' | 'TIER3_BLOCK') => Promise<void>;
  isBusy: boolean;
}

export const TaskDagPanel: React.FC<TaskDagPanelProps> = ({
  tasks,
  fileClaims,
  pendingApprovals,
  finalReport,
  onResolveApproval,
  onTriggerScenario,
  isBusy,
}) => {
  const activeApprovals = pendingApprovals.filter((a) => a.status === 'PENDING');
  const claimsList = Object.values(fileClaims);

  return (
    <div className="space-y-6">
      {/* Tier 2 Owner Approval Cards (When Paused) */}
      {activeApprovals.length > 0 && (
        <section
          aria-label="Owner Approval Required"
          className="border border-amber-500/60 bg-amber-950/20 rounded-lg p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Tier 2 Risk Gate — Explicit Owner Approval Required (Default: Deny)</span>
            </div>
            <span className="text-xs font-mono text-amber-400 tabular-nums">
              Execution Paused
            </span>
          </div>

          {activeApprovals.map((req) => (
            <div
              key={req.id}
              className="border border-slate-800 bg-slate-900 rounded-md p-4 space-y-3"
            >
              <div className="text-xs text-slate-400 font-mono">
                <span>Task: {req.taskId}</span>
                <span aria-hidden="true" className="mx-2">·</span>
                <span>Agent: {req.agent}</span>
                <span aria-hidden="true" className="mx-2">·</span>
                <span>{req.evaluation.tierLabel}</span>
              </div>
              <p className="text-sm text-slate-200 font-medium">
                {req.evaluation.reason}
              </p>
              <div className="text-xs font-mono text-slate-300 bg-slate-950 p-2.5 rounded border border-slate-800">
                Action: {req.action.type}{' '}
                {req.action.command
                  ? `| Command: "${req.action.command}"`
                  : `| Target: "${req.action.targetPath}"`}
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onResolveApproval(req.id, 'DENY')}
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Deny Action (Default Safe)
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onResolveApproval(req.id, 'APPROVE')}
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-slate-800 text-slate-100 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Approve Action & Resume DAG
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Safety & Conflict Verification Controls */}
      <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border border-slate-800 bg-slate-900/70 rounded-lg p-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-200">
            Interactive Safety & Conflict Simulations
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Test deterministic Tier 2 approval pause, Tier 3 catastrophic block, or SHA-256 file conflict detection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onTriggerScenario('TIER2_APPROVAL')}
            className="px-3 py-2 text-xs font-medium rounded-md bg-slate-800 text-amber-300 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Simulate Tier 2 Approval Pause
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onTriggerScenario('FILE_CONFLICT')}
            className="px-3 py-2 text-xs font-medium rounded-md bg-slate-800 text-blue-300 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Simulate SHA-256 File Conflict
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onTriggerScenario('TIER3_BLOCK')}
            className="px-3 py-2 text-xs font-medium rounded-md bg-slate-800 text-red-300 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Simulate Tier 3 .env Block
          </button>
        </div>
      </section>

      {/* Task DAG Execution Table */}
      <section aria-labelledby="dag-heading" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
          <h2 id="dag-heading" className="text-lg font-semibold text-slate-100">
            02. Task DAG & Dependency Execution Graph
          </h2>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            Retry Cap: Max 2 Retries / Task · State File: ./data/state.json
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-900">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
                <th className="py-3 px-4">Task Node & Dependencies</th>
                <th className="py-3 px-4">Assigned Worker</th>
                <th className="py-3 px-4">Read / Write Scope</th>
                <th className="py-3 px-4">Status & Retries</th>
                <th className="py-3 px-4">Worker Summary (TLDR &le; 200 chars)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-sm">
              {tasks.map((task) => (
                <tr key={task.id} className="hover:bg-slate-800/40 transition-colors">
                  <td className="py-3 px-4 align-top">
                    <div className="font-semibold text-slate-100">{task.title}</div>
                    <div className="text-xs font-mono text-slate-400 mt-0.5">
                      ID: {task.id} · depends_on:{' '}
                      {task.depends_on.length > 0
                        ? task.depends_on.join(', ')
                        : 'root (none)'}
                    </div>
                  </td>
                  <td className="py-3 px-4 align-top whitespace-nowrap text-xs font-mono text-slate-300">
                    {task.assignedAgent}
                  </td>
                  <td className="py-3 px-4 align-top text-xs font-mono space-y-1">
                    <div className="text-slate-400">
                      R: {task.read_paths.join(', ') || 'none'}
                    </div>
                    <div className="text-slate-300">
                      W: {task.write_paths.join(', ') || 'none (READ-ONLY)'}
                    </div>
                  </td>
                  <td className="py-3 px-4 align-top whitespace-nowrap text-xs font-mono tabular-nums">
                    <div className="flex items-center gap-1.5">
                      {task.status === 'COMPLETED' && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      {task.status === 'PAUSED_APPROVAL' && (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      )}
                      {(task.status === 'FAILED' ||
                        task.status === 'CONFLICT_BLOCKED') && (
                        <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      )}
                      {task.status === 'STOPPED' && (
                        <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      )}
                      {(task.status === 'PENDING' || task.status === 'RUNNING') && (
                        <Clock className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      )}
                      <span
                        className={
                          task.status === 'COMPLETED'
                            ? 'text-emerald-400 font-semibold'
                            : task.status === 'PAUSED_APPROVAL'
                            ? 'text-amber-400 font-semibold'
                            : task.status === 'FAILED' ||
                              task.status === 'CONFLICT_BLOCKED'
                            ? 'text-red-400 font-semibold'
                            : 'text-slate-300'
                        }
                      >
                        {task.status}
                      </span>
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      Retries: {task.retries} / {task.maxRetries}
                    </div>
                  </td>
                  <td className="py-3 px-4 align-top text-xs text-slate-300 max-w-md">
                    {task.error ? (
                      <div className="text-red-400 font-mono">{task.error}</div>
                    ) : (
                      <div>{task.outputTldr || task.description}</div>
                    )}
                    {task.rawTestResult && (
                      <div className="mt-1.5 font-mono text-emerald-400 tabular-nums">
                        Raw Test Output: {task.rawTestResult.passed} passed,{' '}
                        {task.rawTestResult.failed} failed
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* SHA-256 File Claims & Optimistic Locking Table */}
      <section aria-labelledby="claims-heading" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
          <h2 id="claims-heading" className="text-lg font-semibold text-slate-100">
            03. Optimistic SHA-256 File Ownership Claims
          </h2>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            Active File Claims: {claimsList.length}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-900">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
                <th className="py-2.5 px-4">Workspace File Path</th>
                <th className="py-2.5 px-4">Claim Owner & Task</th>
                <th className="py-2.5 px-4">SHA-256 Before</th>
                <th className="py-2.5 px-4">SHA-256 After</th>
                <th className="py-2.5 px-4">Concurrent Readers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-xs font-mono">
              {claimsList.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-slate-400">
                    No active file claims recorded yet. Execute a goal to populate SHA-256 locks.
                  </td>
                </tr>
              ) : (
                claimsList.map((claim) => (
                  <tr key={claim.path} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 text-slate-200 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <span>{claim.path}</span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {claim.ownerAgent} ({claim.taskId})
                    </td>
                    <td className="py-2.5 px-4 text-slate-400 tabular-nums">
                      {claim.sha256Before.slice(0, 14)}...
                    </td>
                    <td className="py-2.5 px-4 text-emerald-400 tabular-nums">
                      {claim.sha256After
                        ? `${claim.sha256After.slice(0, 14)}...`
                        : 'Unmodified (Read Lock)'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-400">
                      {claim.readers.map((r) => r.agent).join(', ') || 'None'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Main Coordinator Final Verification Report */}
      {finalReport && (
        <section
          aria-labelledby="final-report-heading"
          className="border border-slate-800 bg-slate-900 rounded-lg p-4 space-y-2"
        >
          <h3
            id="final-report-heading"
            className="text-sm font-semibold text-slate-100"
          >
            Main Coordinator Final Synthesis Report
          </h3>
          <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap leading-relaxed bg-slate-950 p-3 rounded border border-slate-800">
            {finalReport}
          </pre>
        </section>
      )}
    </div>
  );
};

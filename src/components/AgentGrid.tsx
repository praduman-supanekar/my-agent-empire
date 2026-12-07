import React from 'react';
import type { AgentMetadata, TaskNode } from '../types/empire';

interface AgentGridProps {
  agents: AgentMetadata[];
  tasks: TaskNode[];
}

export const AgentGrid: React.FC<AgentGridProps> = ({ agents, tasks }) => {
  return (
    <section aria-labelledby="agents-heading" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <h2 id="agents-heading" className="text-lg font-semibold text-slate-100">
            01. Canonical 7-Agent Architecture
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            One-level Coordinator-to-Worker topology. Workers never spawn sub-workers.
          </p>
        </div>
        <div className="text-xs text-slate-400 font-mono tabular-nums">
          <span>Active Roster: {agents.length} / 7 Agents</span>
          <span aria-hidden="true" className="mx-2">·</span>
          <span>Max Parallel Workers: 3</span>
        </div>
      </div>

      <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-900">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
              <th className="py-3 px-4">Agent Name & Role</th>
              <th className="py-3 px-4">Access Mode</th>
              <th className="py-3 px-4">Allowed Path Scope</th>
              <th className="py-3 px-4">Assigned Task Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800 text-sm">
            {agents.map((agent, idx) => {
              const assignedTasks = tasks.filter(
                (t) => t.assignedAgent === agent.role
              );
              const latestTask = assignedTasks[0];
              const statusText =
                agent.role === 'MAIN_COORDINATOR'
                  ? 'Coordinator (DAG Root)'
                  : latestTask
                  ? `${latestTask.status} (${latestTask.id})`
                  : 'Standby';

              return (
                <tr
                  key={agent.role}
                  className="hover:bg-slate-800/40 transition-colors"
                >
                  <td className="py-3 px-4 align-top">
                    <div className="font-semibold text-slate-100">
                      {idx + 1}. {agent.name}
                    </div>
                    <div className="text-xs text-slate-400 font-mono mt-0.5">
                      {agent.role}
                    </div>
                    <p className="text-xs text-slate-400 mt-1 max-w-md">
                      {agent.description}
                    </p>
                  </td>
                  <td className="py-3 px-4 align-top whitespace-nowrap text-xs font-mono">
                    {agent.readOnly ? (
                      <span className="text-amber-400">
                        READ-ONLY · No Shell
                      </span>
                    ) : agent.canExecuteShell ? (
                      <span className="text-blue-400">
                        Scoped Write · Test Runner
                      </span>
                    ) : (
                      <span className="text-emerald-400">
                        Scoped Write · SHA-256 Lock
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 align-top text-xs text-slate-300 font-mono">
                    {agent.allowedScopeDescription}
                  </td>
                  <td className="py-3 px-4 align-top whitespace-nowrap text-xs font-mono tabular-nums">
                    <span
                      className={
                        latestTask?.status === 'COMPLETED'
                          ? 'text-emerald-400 font-medium'
                          : latestTask?.status === 'PAUSED_APPROVAL'
                          ? 'text-amber-400 font-medium'
                          : latestTask?.status === 'FAILED' ||
                            latestTask?.status === 'CONFLICT_BLOCKED'
                          ? 'text-red-400 font-medium'
                          : 'text-slate-300'
                      }
                    >
                      {statusText}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

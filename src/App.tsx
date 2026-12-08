import React, { useCallback, useEffect, useState } from 'react';
import { FolderGit2, OctagonAlert, Play } from 'lucide-react';
import type {
  AgentMetadata,
  OrchestratorState,
  ProviderId,
  ProviderUsageMetrics,
} from './types/empire';
import type { SelfTestSuiteReport } from './diagnostics';
import { AgentGrid } from './components/AgentGrid';
import { TaskDagPanel } from './components/TaskDagPanel';
import { MessageBusPanel } from './components/MessageBusPanel';
import { SecurityAuditPanel } from './components/SecurityAuditPanel';
import {
  ProviderCatalogItem,
  ProviderRouterPanel,
} from './components/ProviderRouterPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';

type ActiveSection =
  | 'dag'
  | 'agents'
  | 'bus'
  | 'security'
  | 'providers'
  | 'diagnostics';

const PROVIDER_OPTIONS: Array<{
  id: ProviderId;
  label: string;
  defaultModel: string;
}> = [
  {
    id: 'auto',
    label: 'Auto Free-Tier Failover (Live -> Mock)',
    defaultModel: 'gemini-3.5-flash-lite',
  },
  {
    id: 'gemini',
    label: 'Google Gemini (gemini-3.5-flash-lite)',
    defaultModel: 'gemini-3.5-flash-lite',
  },
  {
    id: 'groq',
    label: 'Groq Cloud (llama-3.3-70b-versatile)',
    defaultModel: 'llama-3.3-70b-versatile',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter Free (llama-3.3-70b:free)',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
  },
  {
    id: 'github',
    label: 'GitHub Models (gpt-4o-mini)',
    defaultModel: 'gpt-4o-mini',
  },
  {
    id: 'mock',
    label: 'Mock / Dry-Run (Zero-Key Mode)',
    defaultModel: 'empire-deterministic-mock-v1',
  },
];

export default function App() {
  const [state, setState] = useState<OrchestratorState | null>(null);
  const [agents, setAgents] = useState<AgentMetadata[]>([]);
  const [providers, setProviders] = useState<ProviderCatalogItem[]>([]);
  const [providerMetrics, setProviderMetrics] = useState<ProviderUsageMetrics[]>(
    []
  );
  const [goalInput, setGoalInput] = useState(
    'Build and verify token-bucket rate limiter middleware with SHA-256 locking and security audit'
  );
  const [workspaceInput, setWorkspaceInput] = useState('./workspace');
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>('auto');
  const [activeSection, setActiveSection] = useState<ActiveSection>('dag');
  const [isBusy, setIsBusy] = useState(false);
  const [diagReport, setDiagReport] = useState<SelfTestSuiteReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        state: OrchestratorState;
        agents: AgentMetadata[];
        providers: ProviderCatalogItem[];
        providerMetrics: ProviderUsageMetrics[];
      };
      setState(data.state);
      if (data.state.workspaceDir) {
        setWorkspaceInput(data.state.workspaceDir);
      }
      if (data.state.selectedProvider) {
        setSelectedProvider(data.state.selectedProvider);
      }
      setAgents(data.agents);
      setProviders(data.providers);
      setProviderMetrics(data.providerMetrics);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleRunDiagnostics = useCallback(async () => {
    setRunningDiag(true);
    try {
      const res = await fetch('/api/self-test', { method: 'POST' });
      const report = (await res.json()) as SelfTestSuiteReport;
      setDiagReport(report);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningDiag(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
    handleRunDiagnostics();
  }, [fetchState, handleRunDiagnostics]);

  const handleSelectProvider = async (provider: ProviderId, model: string) => {
    setSelectedProvider(provider);
    const res = await fetch('/api/provider', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, model }),
    });
    const data = (await res.json()) as {
      state: OrchestratorState;
      providerMetrics: ProviderUsageMetrics[];
    };
    setState(data.state);
    setProviderMetrics(data.providerMetrics);
  };

  const handleDispatchGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalInput.trim()) return;
    setIsBusy(true);
    setErrorMsg(null);
    const chosenOption =
      PROVIDER_OPTIONS.find((p) => p.id === selectedProvider) ||
      PROVIDER_OPTIONS[0];
    try {
      const res = await fetch('/api/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: goalInput.trim(),
          workspaceDir: workspaceInput.trim() || './workspace',
          provider: selectedProvider,
          model: chosenOption.defaultModel,
        }),
      });
      const data = (await res.json()) as {
        state: OrchestratorState;
        providerMetrics: ProviderUsageMetrics[];
        error?: string;
      };
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Failed to dispatch orchestration goal');
      }
      setState(data.state);
      if (data.providerMetrics) setProviderMetrics(data.providerMetrics);
      setActiveSection('dag');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleEmergencyStop = async () => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/stop', { method: 'POST' });
      const data = (await res.json()) as { state: OrchestratorState };
      setState(data.state);
    } finally {
      setIsBusy(false);
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'APPROVE' | 'DENY'
  ) => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId, decision }),
      });
      const data = (await res.json()) as { state: OrchestratorState };
      setState(data.state);
    } finally {
      setIsBusy(false);
    }
  };

  const handleTriggerScenario = async (
    mode: 'TIER2_APPROVAL' | 'FILE_CONFLICT' | 'TIER3_BLOCK'
  ) => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/demo-scenario', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = (await res.json()) as { state: OrchestratorState };
      setState(data.state);
    } finally {
      setIsBusy(false);
    }
  };

  const handleSimulateFailover = async (): Promise<string> => {
    const res = await fetch('/api/provider/simulate-failover', {
      method: 'POST',
    });
    const data = (await res.json()) as {
      failoverResult: { failoverChain: string[] };
      state: OrchestratorState;
      providerMetrics: ProviderUsageMetrics[];
    };
    setState(data.state);
    setProviderMetrics(data.providerMetrics);
    return data.failoverResult.failoverChain.join(' -> ');
  };

  const completedTasksCount =
    state?.tasks.filter((t) => t.status === 'COMPLETED').length ?? 0;
  const totalTasksCount = state?.tasks.length ?? 6;
  const pendingApprovalCount =
    state?.pendingApprovals.filter((a) => a.status === 'PENDING').length ?? 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-4 sm:px-6 py-3.5 border-b border-slate-800 bg-slate-950">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('dag');
          }}
          className="text-base sm:text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          PocketSwarm
        </a>

        {/* Zone 2: 5 concise single-line text navigation links */}
        <nav
          aria-label="Primary sections"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400"
        >
          <a
            href="#dag"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('dag');
            }}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'dag'
                ? 'text-slate-100 underline underline-offset-4'
                : ''
            }`}
          >
            Task DAG
          </a>
          <a
            href="#agents"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('agents');
            }}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'agents'
                ? 'text-slate-100 underline underline-offset-4'
                : ''
            }`}
          >
            7 Agents
          </a>
          <a
            href="#bus"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('bus');
            }}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'bus'
                ? 'text-slate-100 underline underline-offset-4'
                : ''
            }`}
          >
            Message Bus
          </a>
          <a
            href="#security"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('security');
            }}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'security'
                ? 'text-slate-100 underline underline-offset-4'
                : ''
            }`}
          >
            Risk Gate
          </a>
          <a
            href="#diagnostics"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('diagnostics');
            }}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'diagnostics'
                ? 'text-slate-100 underline underline-offset-4'
                : ''
            }`}
          >
            Diagnostics
          </a>
        </nav>

        {/* Zone 3: 1 primary action (Emergency Stop) */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleEmergencyStop}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <OctagonAlert className="w-3.5 h-3.5 shrink-0" />
            <span>Emergency Stop</span>
          </button>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Goal Orchestration & Real Workspace Control Bar */}
        <section
          aria-labelledby="orchestrator-control-heading"
          className="border border-slate-800 bg-slate-900 rounded-lg p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
            <div>
              <h1
                id="orchestrator-control-heading"
                className="text-xl sm:text-2xl font-bold text-slate-100 tracking-tight"
                style={{ textWrap: 'balance' }}
              >
                PocketSwarm · 7-Agent Coding Orchestrator
              </h1>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 mt-1.5 font-mono tabular-nums">
                <span>Status: {state?.status || 'READY'}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Workspace: {state?.workspaceDir || './workspace'} (
                  {state?.workspaceFiles?.length ?? 4} files)
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  DAG: {completedTasksCount}/{totalTasksCount} Tasks
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Diagnostics:{' '}
                  {diagReport
                    ? `${diagReport.passedChecks}/${diagReport.totalChecks} Passed`
                    : 'Running...'}
                </span>
              </div>
            </div>
          </div>

          <form onSubmit={handleDispatchGoal} className="space-y-3">
            {/* Workspace Path & Live Provider Selector Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="workspace-dir-input"
                  className="block text-xs font-medium text-slate-300 mb-1"
                >
                  Target Workspace Path (Jailed to Repository Root)
                </label>
                <div className="relative flex items-center">
                  <FolderGit2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                  <input
                    id="workspace-dir-input"
                    type="text"
                    value={workspaceInput}
                    onChange={(e) => setWorkspaceInput(e.target.value)}
                    placeholder="./workspace"
                    className="w-full pl-8 pr-3 py-2 text-xs font-mono bg-slate-950 border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="provider-mode-select"
                  className="block text-xs font-medium text-slate-300 mb-1"
                >
                  Live Provider Router (₹0 Free-Tier First)
                </label>
                <select
                  id="provider-mode-select"
                  value={selectedProvider}
                  onChange={(e) => {
                    const nextId = e.target.value as ProviderId;
                    const opt =
                      PROVIDER_OPTIONS.find((p) => p.id === nextId) ||
                      PROVIDER_OPTIONS[0];
                    handleSelectProvider(nextId, opt.defaultModel);
                  }}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-950 border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {PROVIDER_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Goal Input & Dispatch CTA Row */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <label htmlFor="goal-input" className="sr-only">
                Coding Goal for Main Coordinator Agent
              </label>
              <input
                id="goal-input"
                type="text"
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                placeholder="Enter coding goal for Main Coordinator Agent to decompose into a 7-agent Task DAG..."
                className="flex-1 px-3.5 py-2.5 text-sm bg-slate-950 border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={isBusy}
                className="flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {isBusy ? 'Orchestrating DAG...' : 'Dispatch 7-Agent DAG'}
                </span>
              </button>
            </div>
          </form>

          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-md bg-red-950/40 border border-red-800 text-xs font-mono text-red-300"
            >
              Runtime Alert: {errorMsg}
            </div>
          )}
        </section>

        {/* Mobile & Desktop Workspace View Selector Tabs */}
        <div
          role="tablist"
          aria-label="Orchestrator Workspace Views"
          className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5 p-1.5 bg-slate-900 border border-slate-800 rounded-lg"
        >
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'dag'}
            onClick={() => setActiveSection('dag')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'dag'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Task DAG ({totalTasksCount})
            {pendingApprovalCount > 0 ? ` · ${pendingApprovalCount} Confirm` : ''}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'agents'}
            onClick={() => setActiveSection('agents')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'agents'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            7-Agent Roster (7/7)
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'bus'}
            onClick={() => setActiveSection('bus')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'bus'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Message Bus ({state?.messages.length ?? 0})
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'security'}
            onClick={() => setActiveSection('security')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'security'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            4-Tier Risk Gate ({state?.auditLog.length ?? 0})
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'providers'}
            onClick={() => setActiveSection('providers')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'providers'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Provider Router (₹0)
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeSection === 'diagnostics'}
            onClick={() => setActiveSection('diagnostics')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 truncate cursor-pointer ${
              activeSection === 'diagnostics'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Run Diagnostics &amp; Tests
          </button>
        </div>

        {/* Active Workspace View */}
        {activeSection === 'dag' && state && (
          <TaskDagPanel
            tasks={state.tasks}
            fileClaims={state.fileClaims}
            pendingApprovals={state.pendingApprovals}
            finalReport={state.finalReport}
            onResolveApproval={handleResolveApproval}
            onTriggerScenario={handleTriggerScenario}
            isBusy={isBusy}
          />
        )}

        {activeSection === 'agents' && (
          <AgentGrid agents={agents} tasks={state?.tasks ?? []} />
        )}

        {activeSection === 'bus' && (
          <MessageBusPanel messages={state?.messages ?? []} />
        )}

        {activeSection === 'security' && (
          <SecurityAuditPanel auditLog={state?.auditLog ?? []} />
        )}

        {activeSection === 'providers' && (
          <ProviderRouterPanel
            providers={providers}
            metrics={providerMetrics}
            selectedProvider={state?.selectedProvider || 'auto'}
            selectedModel={state?.selectedModel || 'gemini-3.5-flash-lite'}
            onSelectProvider={handleSelectProvider}
            onSimulateFailover={handleSimulateFailover}
          />
        )}

        {activeSection === 'diagnostics' && (
          <DiagnosticsPanel
            report={diagReport}
            running={runningDiag}
            onRunDiagnostics={handleRunDiagnostics}
          />
        )}
      </main>

      {/* Clean Quiet Footer */}
      <footer className="border-t border-slate-900 px-4 sm:px-6 py-4 text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-2">
        <div>
          PocketSwarm v3.0.0 · 7-Agent Coordinator-to-Worker Architecture · Zero-Docker Sandbox + A2A/MCP
        </div>
        <div className="font-mono">
          State Persistence: ./data/state.json · Headless Entrypoint: node cli.mjs
        </div>
      </footer>
    </div>
  );
}

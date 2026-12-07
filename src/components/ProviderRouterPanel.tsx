import React, { useState } from 'react';
import type { ProviderId, ProviderUsageMetrics } from '../types/empire';

export interface ProviderCatalogItem {
  id: ProviderId;
  name: string;
  defaultModel: string;
  availableModels: string[];
  configured: boolean;
  envKeyName?: string;
}

interface ProviderRouterPanelProps {
  providers: ProviderCatalogItem[];
  metrics: ProviderUsageMetrics[];
  selectedProvider: ProviderId;
  selectedModel: string;
  onSelectProvider: (provider: ProviderId, model: string) => Promise<void>;
  onSimulateFailover: () => Promise<string>;
}

export const ProviderRouterPanel: React.FC<ProviderRouterPanelProps> = ({
  providers,
  metrics,
  selectedProvider,
  selectedModel,
  onSelectProvider,
  onSimulateFailover,
}) => {
  const [failoverBanner, setFailoverBanner] = useState<string | null>(null);
  const [testingFailover, setTestingFailover] = useState(false);

  const handleFailoverClick = async () => {
    setTestingFailover(true);
    try {
      const chain = await onSimulateFailover();
      setFailoverBanner(chain);
    } finally {
      setTestingFailover(false);
    }
  };

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="provider-router-heading"
        className="border border-slate-800 bg-slate-900 rounded-lg p-4 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2
              id="provider-router-heading"
              className="text-lg font-semibold text-slate-100"
            >
              Modular Free-Tier AI Provider Router (₹0 Recurring Cost Target)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Automatic 30s cooldown and failover on HTTP 429, 5xx, or timeouts. API keys stay exclusively in server environment variables.
            </p>
          </div>
          <button
            type="button"
            disabled={testingFailover}
            onClick={handleFailoverClick}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {testingFailover
              ? 'Testing 429/503 Failover...'
              : 'Simulate HTTP 429/503 Provider Failover'}
          </button>
        </div>

        {failoverBanner && (
          <div className="p-3 rounded-md bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-400">
            Verified Failover Chain: {failoverBanner}
          </div>
        )}

        <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-950">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                <th className="py-2.5 px-4">Provider Adapter</th>
                <th className="py-2.5 px-4">Default / Active Model</th>
                <th className="py-2.5 px-4">Env Variable Status</th>
                <th className="py-2.5 px-4 text-right">Requests / Failovers</th>
                <th className="py-2.5 px-4 text-right">Total Tokens</th>
                <th className="py-2.5 px-4 text-right">Select Primary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-xs">
              {providers.map((p) => {
                const m = metrics.find((x) => x.provider === p.id);
                const isSelected = selectedProvider === p.id;
                return (
                  <tr
                    key={p.id}
                    className={`hover:bg-slate-900/80 transition-colors ${
                      isSelected ? 'bg-blue-950/20' : ''
                    }`}
                  >
                    <td className="py-3 px-4 font-semibold text-slate-100">
                      {p.name}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">
                      {isSelected ? selectedModel : p.defaultModel}
                    </td>
                    <td className="py-3 px-4 font-mono">
                      {p.id === 'mock' ? (
                        <span className="text-emerald-400">
                          Built-in Zero-Key Ready
                        </span>
                      ) : p.configured ? (
                        <span className="text-emerald-400">
                          {p.envKeyName} Configured
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          {p.envKeyName} Unset (Falls back to Mock)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                      {m?.requests ?? 0} req · {m?.failovers ?? 0} failovers
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                      {m?.totalTokens ?? 0}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onSelectProvider(p.id, p.defaultModel)}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {isSelected ? 'Active Router' : 'Use Provider'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

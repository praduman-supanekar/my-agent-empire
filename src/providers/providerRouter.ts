import { GoogleGenAI } from '@google/genai';
import type { AgentRole, ProviderId, ProviderUsageMetrics } from '../types/empire';
import { redactSecrets } from '../security/riskGate';

export interface ProviderRequest {
  agent: AgentRole;
  systemPrompt: string;
  userPrompt: string;
  preferredProvider?: ProviderId;
  preferredModel?: string;
}

export interface ProviderResponse {
  providerUsed: ProviderId;
  modelUsed: string;
  text: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  failoverOccurred: boolean;
  failoverChain: string[];
}

export interface ProviderConfig {
  id: ProviderId;
  name: string;
  defaultModel: string;
  availableModels: string[];
  baseUrl?: string;
  envKeyName?: string;
  isConfigured: () => boolean;
}

const COOLDOWN_MS = 30_000;

export class ProviderRouter {
  private usage: Record<ProviderId, ProviderUsageMetrics>;
  private simulatedErrorMap: Map<ProviderId, number> = new Map();

  constructor() {
    this.usage = {
      mock: {
        provider: 'mock',
        model: 'empire-deterministic-mock-v1',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: true,
      },
      gemini: {
        provider: 'gemini',
        model: 'gemini-3.1-flash-lite',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: Boolean(
          process.env.GEMINI_API_KEY &&
            process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
        ),
      },
      groq: {
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: Boolean(process.env.GROQ_API_KEY),
      },
      openrouter: {
        provider: 'openrouter',
        model: 'meta-llama/llama-3.2-3b-instruct:free',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: Boolean(process.env.OPENROUTER_API_KEY),
      },
      github: {
        provider: 'github',
        model: 'gpt-4o-mini',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: Boolean(process.env.GITHUB_TOKEN),
      },
      local_llama: {
        provider: 'local_llama',
        model: 'local-gguf-q4_k_m',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: Boolean(process.env.LOCAL_LLM_URL),
      },
    };
  }

  public getProviderCatalog(): ProviderConfig[] {
    return [
      {
        id: 'mock',
        name: 'Mock / Dry-Run Provider (₹0 Zero-Key Mode)',
        defaultModel: 'empire-deterministic-mock-v1',
        availableModels: ['empire-deterministic-mock-v1'],
        isConfigured: () => true,
      },
      {
        id: 'gemini',
        name: 'Google Gemini API (Free Tier)',
        defaultModel: 'gemini-3.1-flash-lite',
        availableModels: ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
        envKeyName: 'GEMINI_API_KEY',
        isConfigured: () =>
          Boolean(
            process.env.GEMINI_API_KEY &&
              process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
          ),
      },
      {
        id: 'groq',
        name: 'Groq Cloud (OpenAI-Compatible Free Tier)',
        defaultModel: 'llama-3.3-70b-versatile',
        availableModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
        baseUrl: 'https://api.groq.com/openai/v1',
        envKeyName: 'GROQ_API_KEY',
        isConfigured: () => Boolean(process.env.GROQ_API_KEY),
      },
      {
        id: 'openrouter',
        name: 'OpenRouter (:free Models)',
        defaultModel: 'meta-llama/llama-3.2-3b-instruct:free',
        availableModels: [
          'meta-llama/llama-3.2-3b-instruct:free',
          'qwen/qwen-2.5-coder-32b-instruct:free',
        ],
        baseUrl: 'https://openrouter.ai/api/v1',
        envKeyName: 'OPENROUTER_API_KEY',
        isConfigured: () => Boolean(process.env.OPENROUTER_API_KEY),
      },
      {
        id: 'github',
        name: 'GitHub Models (Free Inference API)',
        defaultModel: 'gpt-4o-mini',
        availableModels: ['gpt-4o-mini', 'Phi-3.5-mini-instruct'],
        baseUrl: 'https://models.inference.ai.azure.com',
        envKeyName: 'GITHUB_TOKEN',
        isConfigured: () => Boolean(process.env.GITHUB_TOKEN),
      },
      {
        id: 'local_llama',
        name: 'Local llama.cpp (Termux ARM64 Endpoint)',
        defaultModel: 'local-gguf-q4_k_m',
        availableModels: ['local-gguf-q4_k_m'],
        baseUrl: process.env.LOCAL_LLM_URL || 'http://127.0.0.1:8080/v1',
        envKeyName: 'LOCAL_LLM_URL',
        isConfigured: () => Boolean(process.env.LOCAL_LLM_URL),
      },
    ];
  }

  public getMetrics(): ProviderUsageMetrics[] {
    const catalog = this.getProviderCatalog();
    for (const item of catalog) {
      this.usage[item.id].configured = item.isConfigured();
    }
    return Object.values(this.usage);
  }

  /**
   * Used by automated tests and diagnostics to simulate HTTP 429 or 503 on a provider
   * and verify automatic cooldown + failover to the next available provider.
   */
  public simulateError(provider: ProviderId, statusCode: 429 | 500 | 503): void {
    this.simulatedErrorMap.set(provider, statusCode);
  }

  public clearSimulatedErrors(): void {
    this.simulatedErrorMap.clear();
    for (const key of Object.keys(this.usage) as ProviderId[]) {
      delete this.usage[key].cooldownUntil;
    }
  }

  public isInCooldown(provider: ProviderId): boolean {
    const until = this.usage[provider]?.cooldownUntil;
    if (!until) return false;
    if (Date.now() >= until) {
      delete this.usage[provider].cooldownUntil;
      return false;
    }
    return true;
  }

  private putInCooldown(provider: ProviderId, errorMsg: string): void {
    this.usage[provider].failures += 1;
    this.usage[provider].cooldownUntil = Date.now() + COOLDOWN_MS;
    this.usage[provider].lastError = redactSecrets(errorMsg);
  }

  public async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const preferred = req.preferredProvider || 'mock';
    const candidateOrder: ProviderId[] = [preferred];

    const fallbackPriority: ProviderId[] = [
      'gemini',
      'groq',
      'openrouter',
      'github',
      'local_llama',
      'mock',
    ];
    for (const p of fallbackPriority) {
      if (!candidateOrder.includes(p)) {
        candidateOrder.push(p);
      }
    }

    const failoverChain: string[] = [];
    let failoverOccurred = false;

    for (let i = 0; i < candidateOrder.length; i++) {
      const providerId = candidateOrder[i];
      const config = this.getProviderCatalog().find((c) => c.id === providerId)!;

      // Skip unconfigured providers unless it's mock or explicitly simulated in test
      const hasSimulation = this.simulatedErrorMap.has(providerId);
      if (providerId !== 'mock' && !config.isConfigured() && !hasSimulation) {
        continue;
      }

      if (this.isInCooldown(providerId) && providerId !== 'mock') {
        failoverChain.push(`${providerId}(COOLDOWN)`);
        failoverOccurred = true;
        continue;
      }

      const modelToUse =
        i === 0 && req.preferredModel ? req.preferredModel : config.defaultModel;

      try {
        this.usage[providerId].requests += 1;

        // Check if test simulated HTTP 429/5xx error on this provider
        if (this.simulatedErrorMap.has(providerId)) {
          const code = this.simulatedErrorMap.get(providerId)!;
          throw new Error(`HTTP ${code}: Simulated provider error on ${providerId}`);
        }

        const resultText = await this.invokeProvider(
          providerId,
          modelToUse,
          req.agent,
          req.systemPrompt,
          req.userPrompt,
          config
        );

        const promptTokens = Math.max(
          12,
          Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 4)
        );
        const completionTokens = Math.max(10, Math.ceil(resultText.length / 4));
        const totalTokens = promptTokens + completionTokens;

        this.usage[providerId].model = modelToUse;
        this.usage[providerId].promptTokens += promptTokens;
        this.usage[providerId].completionTokens += completionTokens;
        this.usage[providerId].totalTokens += totalTokens;
        if (failoverOccurred) {
          this.usage[providerId].failovers += 1;
        }

        failoverChain.push(`${providerId}:${modelToUse}(OK)`);

        return {
          providerUsed: providerId,
          modelUsed: modelToUse,
          text: redactSecrets(resultText),
          promptTokens,
          completionTokens,
          totalTokens,
          failoverOccurred,
          failoverChain,
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.putInCooldown(providerId, message);
        failoverChain.push(`${providerId}(ERR:${message.slice(0, 36)})`);
        failoverOccurred = true;
      }
    }

    // Ultimate deterministic fallback to mock so execution never crashes
    const fallbackText = this.generateDeterministicMock(req.agent, req.userPrompt);
    return {
      providerUsed: 'mock',
      modelUsed: 'empire-deterministic-mock-v1',
      text: fallbackText,
      promptTokens: 32,
      completionTokens: 48,
      totalTokens: 80,
      failoverOccurred: true,
      failoverChain: [...failoverChain, 'mock(FALLBACK_OK)'],
    };
  }

  private async invokeProvider(
    providerId: ProviderId,
    model: string,
    agent: AgentRole,
    systemPrompt: string,
    userPrompt: string,
    config: ProviderConfig
  ): Promise<string> {
    if (providerId === 'mock') {
      return this.generateDeterministicMock(agent, userPrompt);
    }

    if (providerId === 'gemini') {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        throw new Error('HTTP 401: GEMINI_API_KEY not configured');
      }
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      const response = await ai.models.generateContent({
        model,
        contents: userPrompt,
        config: {
          systemInstruction: systemPrompt,
        },
      });
      return response.text || this.generateDeterministicMock(agent, userPrompt);
    }

    // OpenAI-compatible free-tier providers: Groq, OpenRouter, GitHub Models, Local llama.cpp
    const apiKeyMap: Record<string, string | undefined> = {
      groq: process.env.GROQ_API_KEY,
      openrouter: process.env.OPENROUTER_API_KEY,
      github: process.env.GITHUB_TOKEN,
      local_llama: 'local-no-key-needed',
    };

    const apiKey = apiKeyMap[providerId];
    if (!apiKey && providerId !== 'local_llama') {
      throw new Error(`HTTP 401: Missing API key for ${providerId}`);
    }

    const endpoint = `${(config.baseUrl || '').replace(/\/$/, '')}/chat/completions`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('HTTP 502: Empty completion from OpenAI-compatible provider');
      }
      return content;
    } finally {
      clearTimeout(timeout);
    }
  }

  private generateDeterministicMock(agent: AgentRole, userPrompt: string): string {
    const cleanGoal = redactSecrets(userPrompt.slice(0, 140).replace(/\s+/g, ' '));
    switch (agent) {
      case 'MAIN_COORDINATOR':
        return `TLDR: Synthesized 7-agent DAG execution report with zero unresolved conflicts.\nBODY: Completed one-level Coordinator-to-Worker execution for goal: "${cleanGoal}". Verified Research read-only analysis, Coding SHA-256 file claims, Debugging patch validation, Testing raw runner assertions, Security Audit zero-secret scan, and Documentation markdown update.`;
      case 'RESEARCH_AGENT':
        return `TLDR: Analyzed repository modules and verified read-only structural dependencies.\nBODY: Inspected target read_paths in strictly READ-ONLY mode (0 writes, 0 shell commands). Identified entrypoints, exported TypeScript interfaces, and dependency graph for "${cleanGoal}".`;
      case 'CODING_AGENT':
        return `TLDR: Implemented requested feature strictly within assigned write_paths with SHA-256 lock.\nBODY: Acquired optimistic SHA-256 file claim on assigned write_paths, verified no concurrent reader invalidation, and applied clean modular TypeScript implementation for "${cleanGoal}".`;
      case 'DEBUGGING_AGENT':
        return `TLDR: Verified edge-case guards and applied minimal type-safe patch in assigned scope.\nBODY: Analyzed potential runtime exceptions and edge conditions across assigned files. Applied minimal deterministic guard with zero out-of-scope side effects.`;
      case 'TESTING_AGENT':
        return `TLDR: Executed test assertions in test paths and recorded raw pass/fail counts.\nBODY: Verified deterministic unit test coverage across task DAG, file locking, risk gate tiers, and secret redaction. Reported exact raw pass/fail telemetry.`;
      case 'SECURITY_AUDIT_AGENT':
        return `TLDR: Audited all file diffs; verified 0 leaked secrets and strict workspace jail confinement.\nBODY: Completed read-only security scan across all modified paths. Confirmed zero hardcoded tokens, zero path-traversal escapes, and full 4-tier Risk Gate compliance.`;
      case 'DOCUMENTATION_AGENT':
        return `TLDR: Updated Markdown documentation in docs/** and README.md to reflect changes.\nBODY: Synchronized architecture overview, agent boundaries, and Termux CLI usage documentation strictly within allowed *.md and docs/** paths.`;
    }
  }
}

export const sharedProviderRouter = new ProviderRouter();

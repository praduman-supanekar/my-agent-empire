import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import type { AgentRole, ProviderId, ProviderUsageMetrics } from '../types/empire';
import { redactSecrets } from '../security/riskGate';
import {
  classifyTaskComplexity,
  selectOptimalProviderRoute,
  type ComplexityTier,
} from './complexityRouter';

/**
 * Safely loads `.env` from the current working directory if present.
 */
export function ensureEnvLoaded(): void {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      if (typeof process.loadEnvFile === 'function') {
        process.loadEnvFile(envPath);
      } else {
        dotenv.config({ path: envPath });
      }
    }
  } catch {
    // Ignore if .env is missing or unreadable
  }
}

ensureEnvLoaded();

export type ConcreteProviderId = Exclude<ProviderId, 'auto'>;

export interface ProviderRequest {
  agent: AgentRole;
  systemPrompt: string;
  userPrompt: string;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  expectJson?: boolean;
  allowMockFallbackOnLiveFailure?: boolean;
  complexityTier?: ComplexityTier;
  retryCount?: number;
}

export interface ProviderResponse {
  providerUsed: ConcreteProviderId;
  modelUsed: string;
  text: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  failoverOccurred: boolean;
  failoverChain: string[];
  complexityTier?: ComplexityTier;
}

export interface ProviderConfig {
  id: ConcreteProviderId;
  name: string;
  defaultModel: string;
  availableModels: string[];
  baseUrl?: string;
  envKeyName?: string;
  isConfigured: () => boolean;
}

export interface ShapedHttpCall {
  provider: ConcreteProviderId;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const COOLDOWN_MS = 30_000;

function hasValidEnvKey(val: string | undefined, placeholder?: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (placeholder && trimmed === placeholder) return false;
  return true;
}

export class ProviderRouter {
  private usage: Record<ConcreteProviderId, ProviderUsageMetrics>;
  private simulatedErrorMap: Map<ConcreteProviderId, number> = new Map();
  private customFetch?: typeof fetch;

  constructor(options?: { customFetch?: typeof fetch }) {
    ensureEnvLoaded();
    this.customFetch = options?.customFetch;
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
        model: 'gemini-3.5-flash-lite',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: hasValidEnvKey(
          process.env.GEMINI_API_KEY,
          'MY_GEMINI_API_KEY'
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
        configured: hasValidEnvKey(process.env.GROQ_API_KEY),
      },
      openrouter: {
        provider: 'openrouter',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        requests: 0,
        failures: 0,
        failovers: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        configured: hasValidEnvKey(process.env.OPENROUTER_API_KEY),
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
        configured: hasValidEnvKey(process.env.GITHUB_TOKEN),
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
        configured: Boolean(
          process.env.LOCAL_LLM_URL &&
            process.env.LOCAL_LLM_ENABLED === 'true'
        ),
      },
    };
  }

  public getProviderCatalog(): ProviderConfig[] {
    ensureEnvLoaded();
    return [
      {
        id: 'gemini',
        name: 'Google Gemini API (generativelanguage.googleapis.com/v1beta)',
        defaultModel: 'gemini-3.5-flash-lite',
        availableModels: [
          'gemini-3.5-flash-lite',
          'gemini-2.5-flash',
          'gemini-2.5-pro',
          'gemini-2.0-flash',
        ],
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        envKeyName: 'GEMINI_API_KEY',
        isConfigured: () =>
          hasValidEnvKey(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY'),
      },
      {
        id: 'groq',
        name: 'Groq Cloud (api.groq.com/openai/v1/chat/completions)',
        defaultModel: 'llama-3.3-70b-versatile',
        availableModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
        baseUrl: 'https://api.groq.com/openai/v1',
        envKeyName: 'GROQ_API_KEY',
        isConfigured: () => hasValidEnvKey(process.env.GROQ_API_KEY),
      },
      {
        id: 'openrouter',
        name: 'OpenRouter Free (openrouter.ai/api/v1/chat/completions)',
        defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
        availableModels: [
          'meta-llama/llama-3.3-70b-instruct:free',
          'meta-llama/llama-3.2-3b-instruct:free',
          'qwen/qwen-2.5-coder-32b-instruct:free',
        ],
        baseUrl: 'https://openrouter.ai/api/v1',
        envKeyName: 'OPENROUTER_API_KEY',
        isConfigured: () => hasValidEnvKey(process.env.OPENROUTER_API_KEY),
      },
      {
        id: 'github',
        name: 'GitHub Models (models.inference.ai.azure.com/chat/completions)',
        defaultModel: 'gpt-4o-mini',
        availableModels: ['gpt-4o-mini', 'Phi-3.5-mini-instruct'],
        baseUrl: 'https://models.inference.ai.azure.com',
        envKeyName: 'GITHUB_TOKEN',
        isConfigured: () => hasValidEnvKey(process.env.GITHUB_TOKEN),
      },
      {
        id: 'local_llama',
        name: 'Local llama.cpp (Termux ARM64 Endpoint)',
        defaultModel: 'local-gguf-q4_k_m',
        availableModels: ['local-gguf-q4_k_m'],
        baseUrl: process.env.LOCAL_LLM_URL || 'http://127.0.0.1:8080/v1',
        envKeyName: 'LOCAL_LLM_URL',
        isConfigured: () =>
          Boolean(
            process.env.LOCAL_LLM_URL &&
              process.env.LOCAL_LLM_ENABLED === 'true'
          ),
      },
      {
        id: 'mock',
        name: 'Mock / Dry-Run Provider (₹0 Zero-Key Fallback)',
        defaultModel: 'empire-deterministic-mock-v1',
        availableModels: ['empire-deterministic-mock-v1'],
        isConfigured: () => true,
      },
    ];
  }

  public hasAnyLiveProviderConfigured(): boolean {
    return this.getProviderCatalog().some(
      (c) => c.id !== 'mock' && c.isConfigured()
    );
  }

  public getFirstConfiguredLiveProvider(): ProviderConfig | undefined {
    return this.getProviderCatalog().find(
      (c) => c.id !== 'mock' && c.isConfigured()
    );
  }

  public getMetrics(): ProviderUsageMetrics[] {
    const catalog = this.getProviderCatalog();
    for (const item of catalog) {
      this.usage[item.id].configured = item.isConfigured();
    }
    return Object.values(this.usage);
  }

  public simulateError(
    provider: ConcreteProviderId,
    statusCode: 429 | 500 | 503
  ): void {
    this.simulatedErrorMap.set(provider, statusCode);
  }

  public clearSimulatedErrors(): void {
    this.simulatedErrorMap.clear();
    for (const key of Object.keys(this.usage) as ConcreteProviderId[]) {
      delete this.usage[key].cooldownUntil;
    }
  }

  public isInCooldown(provider: ConcreteProviderId): boolean {
    const until = this.usage[provider]?.cooldownUntil;
    if (!until) return false;
    if (Date.now() >= until) {
      delete this.usage[provider].cooldownUntil;
      return false;
    }
    return true;
  }

  private putInCooldown(provider: ConcreteProviderId, errorMsg: string): void {
    this.usage[provider].failures += 1;
    this.usage[provider].cooldownUntil = Date.now() + COOLDOWN_MS;
    this.usage[provider].lastError = redactSecrets(errorMsg);
  }

  /**
   * Shapes the exact HTTP request (URL, headers, JSON body) for any live provider adapter.
   */
  public shapeHttpRequest(
    providerId: ConcreteProviderId,
    model: string,
    systemPrompt: string,
    userPrompt: string,
    apiKeyOverride?: string,
    expectJson?: boolean
  ): ShapedHttpCall {
    const config = this.getProviderCatalog().find((c) => c.id === providerId)!;

    if (providerId === 'gemini') {
      const apiKey = (
        apiKeyOverride ||
        process.env.GEMINI_API_KEY ||
        ''
      ).trim();
      const base =
        config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
      const url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
      const body: Record<string, unknown> = {
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
      };
      if (expectJson) {
        body.generationConfig = {
          responseMimeType: 'application/json',
        };
      }
      return {
        provider: 'gemini',
        url,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
          'User-Agent': 'aistudio-build',
        },
        body,
      };
    }

    const apiKeyMap: Record<string, string | undefined> = {
      groq: (apiKeyOverride || process.env.GROQ_API_KEY || '').trim(),
      openrouter: (
        apiKeyOverride ||
        process.env.OPENROUTER_API_KEY ||
        ''
      ).trim(),
      github: (apiKeyOverride || process.env.GITHUB_TOKEN || '').trim(),
      local_llama: 'local-no-key-needed',
    };

    const apiKey = apiKeyMap[providerId] || '';
    const baseUrl = (config.baseUrl || '').replace(/\/$/, '');
    const url = baseUrl.endsWith('/chat/completions')
      ? baseUrl
      : `${baseUrl}/chat/completions`;

    return {
      provider: providerId,
      url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    };
  }

  public async complete(req: ProviderRequest): Promise<ProviderResponse> {
    ensureEnvLoaded();
    const preferred = req.preferredProvider || 'auto';
    const anyLiveConfigured = this.hasAnyLiveProviderConfigured();
    const hasSimulatedErrors = this.simulatedErrorMap.size > 0;

    // Build candidate provider chain
    const candidateOrder: ConcreteProviderId[] = [];

    if (preferred === 'mock') {
      candidateOrder.push('mock');
    } else {
      if (preferred !== 'auto') {
        candidateOrder.push(preferred);
      }
      const livePriority: ConcreteProviderId[] = [
        'gemini',
        'groq',
        'openrouter',
        'github',
        'local_llama',
      ];
      for (const p of livePriority) {
        if (!candidateOrder.includes(p)) {
          candidateOrder.push(p);
        }
      }

      // Only append 'mock' to the candidate list when:
      // 1) ZERO live API keys exist in .env, OR
      // 2) Simulated 429/5xx failover tests are running, OR
      // 3) allowMockFallbackOnLiveFailure is explicitly enabled
      if (
        !anyLiveConfigured ||
        hasSimulatedErrors ||
        req.allowMockFallbackOnLiveFailure
      ) {
        candidateOrder.push('mock');
      }
    }

    const failoverChain: string[] = [];
    let failoverOccurred = false;
    const liveErrors: string[] = [];

    for (let i = 0; i < candidateOrder.length; i++) {
      const providerId = candidateOrder[i];
      const config = this.getProviderCatalog().find((c) => c.id === providerId)!;

      const hasSimulation = this.simulatedErrorMap.has(providerId);
      if (providerId !== 'mock' && !config.isConfigured() && !hasSimulation) {
        continue;
      }

      if (this.isInCooldown(providerId) && providerId !== 'mock') {
        failoverChain.push(`${providerId}(COOLDOWN)`);
        failoverOccurred = true;
        continue;
      }

      // Ensure live providers NEVER receive 'empire-deterministic-mock-v1' as model name
      const requestedModel = req.preferredModel;
      const isValidLiveModel =
        requestedModel &&
        requestedModel !== 'auto' &&
        requestedModel !== 'empire-deterministic-mock-v1' &&
        config.availableModels.includes(requestedModel);

      const modelToUse =
        providerId === 'mock'
          ? 'empire-deterministic-mock-v1'
          : i === 0 && isValidLiveModel
          ? requestedModel!
          : config.defaultModel;

      try {
        this.usage[providerId].requests += 1;

        if (this.simulatedErrorMap.has(providerId)) {
          const code = this.simulatedErrorMap.get(providerId)!;
          throw new Error(`HTTP ${code}: Simulated provider error on ${providerId}`);
        }

        const result = await this.invokeProvider(
          providerId,
          modelToUse,
          req.agent,
          req.systemPrompt,
          req.userPrompt,
          req.expectJson
        );

        const promptTokens =
          result.promptTokens ??
          Math.max(
            12,
            Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 4)
          );
        const completionTokens =
          result.completionTokens ??
          Math.max(10, Math.ceil(result.text.length / 4));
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
          text: redactSecrets(result.text),
          promptTokens,
          completionTokens,
          totalTokens,
          failoverOccurred,
          failoverChain,
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const redactedErr = redactSecrets(message);
        if (!hasSimulation) {
          console.error(
            `[ProviderRouter] Live call to ${providerId} (${modelToUse}) failed: ${redactedErr}`
          );
        }
        liveErrors.push(`${providerId}(${modelToUse}): ${redactedErr}`);
        this.putInCooldown(providerId, redactedErr);
        failoverChain.push(`${providerId}(ERR:${redactedErr.slice(0, 36)})`);
        failoverOccurred = true;
      }
    }

    // If a live provider was configured and requested (and no simulation is active),
    // throw the explicit live API error instead of silently masking it with mock output!
    if (
      preferred !== 'mock' &&
      anyLiveConfigured &&
      !hasSimulatedErrors &&
      !req.allowMockFallbackOnLiveFailure
    ) {
      throw new Error(
        `All configured live AI providers failed: ${liveErrors.join(' | ')}`
      );
    }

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
    providerId: ConcreteProviderId,
    model: string,
    agent: AgentRole,
    systemPrompt: string,
    userPrompt: string,
    expectJson?: boolean
  ): Promise<{
    text: string;
    promptTokens?: number;
    completionTokens?: number;
  }> {
    if (providerId === 'mock') {
      return {
        text: this.generateDeterministicMock(agent, userPrompt),
      };
    }

    const fetchFn = this.customFetch || globalThis.fetch;
    const shaped = this.shapeHttpRequest(
      providerId,
      model,
      systemPrompt,
      userPrompt,
      undefined,
      expectJson
    );

    if (providerId === 'gemini') {
      const apiKey = shaped.headers['x-goog-api-key'];
      if (!hasValidEnvKey(apiKey, 'MY_GEMINI_API_KEY')) {
        throw new Error('HTTP 401: GEMINI_API_KEY not configured');
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const res = await fetchFn(shaped.url, {
          method: 'POST',
          headers: shaped.headers,
          body: JSON.stringify(shaped.body),
          signal: controller.signal,
        });

        if (!res.ok) {
          let errBody = '';
          try {
            errBody = (await res.text()).slice(0, 300);
          } catch {
            // ignore
          }
          throw new Error(
            `HTTP ${res.status} ${res.statusText}${errBody ? ` - ${errBody}` : ''}`
          );
        }

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
          };
        };

        const text =
          data.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || '')
            .join('') || '';
        if (!text) {
          throw new Error('HTTP 502: Empty Gemini response');
        }

        return {
          text,
          promptTokens: data.usageMetadata?.promptTokenCount,
          completionTokens: data.usageMetadata?.candidatesTokenCount,
        };
      } finally {
        clearTimeout(timeout);
      }
    }

    // OpenAI-compatible free-tier providers: Groq, OpenRouter, GitHub Models, Local llama.cpp
    const authHeader = shaped.headers.Authorization || '';
    if (
      (!authHeader || authHeader === 'Bearer ') &&
      providerId !== 'local_llama'
    ) {
      throw new Error(`HTTP 401: Missing API key for ${providerId}`);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);

    try {
      const res = await fetchFn(shaped.url, {
        method: 'POST',
        headers: shaped.headers,
        body: JSON.stringify(shaped.body),
        signal: controller.signal,
      });

      if (!res.ok) {
        let errBody = '';
        try {
          errBody = (await res.text()).slice(0, 300);
        } catch {
          // ignore
        }
        throw new Error(
          `HTTP ${res.status} ${res.statusText}${errBody ? ` - ${errBody}` : ''}`
        );
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
        };
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('HTTP 502: Empty completion from OpenAI-compatible provider');
      }
      return {
        text: content,
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
      };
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

import type { ConcreteProviderId } from './providerRouter';

export type ComplexityTier = 'LOW' | 'MEDIUM' | 'HIGH';

export interface TaskComplexityInput {
  role: string;
  goal: string;
  writePaths?: string[];
  retryCount?: number;
}

export interface TaskComplexityClassification {
  tier: ComplexityTier;
  reason: string;
}

export type AvailableProviderInput =
  | ConcreteProviderId
  | 'local'
  | { id: ConcreteProviderId | 'local'; configured?: boolean };

export interface OptimalProviderRoute {
  tier: ComplexityTier;
  preferredProvider: ConcreteProviderId;
  provider: ConcreteProviderId;
  preferredModel: string;
  model: string;
  fallbackChain: ConcreteProviderId[];
  reason: string;
}

const DEFAULT_MODEL_BY_PROVIDER: Record<ConcreteProviderId, string> = {
  local_llama: 'local-gguf-q4_k_m',
  gemini: 'gemini-3.5-flash-lite',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
  github: 'gpt-4o-mini',
  mock: 'empire-deterministic-mock-v1',
};

/**
 * Classifies a swarm task into LOW, MEDIUM, or HIGH complexity tier:
 * - HIGH: retryCount >= 1 escalation, MAIN_COORDINATOR DAG planning, SECURITY_AUDIT_AGENT,
 *         DEBUGGING_AGENT / auto-repair, or multi-file architectural edits.
 * - LOW:  DOCUMENTATION_AGENT, RESEARCH_AGENT read-only summary, or simple single-file markdown/doc edits with retryCount === 0.
 * - MEDIUM: Standard single-file CODING_AGENT or TESTING_AGENT tasks with retryCount === 0.
 */
export function classifyTaskComplexity(
  task: TaskComplexityInput
): TaskComplexityClassification {
  const retryCount = task.retryCount ?? 0;
  const role = (task.role || '').toUpperCase().trim();
  const goalLower = (task.goal || '').toLowerCase();
  const concreteWritePaths = (task.writePaths || []).filter(
    (p) => !p.includes('*')
  );

  // 1. Escalate immediately to HIGH if retryCount >= 1
  if (retryCount >= 1) {
    return {
      tier: 'HIGH',
      reason: `Escalated to HIGH complexity tier due to retryCount=${retryCount}`,
    };
  }

  // 2. Coordinator DAG decomposition, Security Audit, or Debugging/Auto-Repair are HIGH complexity
  if (role === 'MAIN_COORDINATOR') {
    return {
      tier: 'HIGH',
      reason: 'Main Coordinator topological DAG planning and synthesis requires HIGH tier reasoning',
    };
  }

  if (role === 'SECURITY_AUDIT_AGENT') {
    return {
      tier: 'HIGH',
      reason: 'Security Audit diff & vulnerability verification requires HIGH tier precision',
    };
  }

  if (
    role === 'DEBUGGING_AGENT' ||
    /\b(auto-repair|rollback|multi-file|security|vulnerability|deadlock|race condition|refactor architecture)\b/i.test(
      goalLower
    ) ||
    concreteWritePaths.length > 2
  ) {
    return {
      tier: 'HIGH',
      reason: `Multi-file debugging or high-complexity objective (${role || 'worker'}) requires HIGH tier`,
    };
  }

  // 3. Documentation, read-only research summaries, or simple single-file doc edits with retryCount === 0 are LOW complexity
  const isDocOnly =
    concreteWritePaths.length > 0 &&
    concreteWritePaths.every((p) => p.toLowerCase().endsWith('.md'));

  if (
    role === 'DOCUMENTATION_AGENT' ||
    isDocOnly ||
    (role === 'RESEARCH_AGENT' &&
      !/\b(security|architecture|multi-file|complex)\b/i.test(goalLower))
  ) {
    return {
      tier: 'LOW',
      reason: `Low-complexity documentation or single-file summary (${role || 'doc'}) eligible for local SLM / fast free tier`,
    };
  }

  // 4. Default standard single-file coding/testing is MEDIUM
  return {
    tier: 'MEDIUM',
    reason: `Standard scoped implementation/testing task (${role || 'worker'}) routed to balanced MEDIUM tier`,
  };
}

function resolveConfiguredProviders(
  availableProviders?:
    | AvailableProviderInput[]
    | Partial<Record<ConcreteProviderId | 'local', boolean>>
): Set<ConcreteProviderId> {
  const configured = new Set<ConcreteProviderId>();

  if (Array.isArray(availableProviders)) {
    for (const item of availableProviders) {
      if (typeof item === 'string') {
        const normalized: ConcreteProviderId =
          item === 'local' ? 'local_llama' : item;
        if (normalized !== 'mock') {
          configured.add(normalized);
        }
      } else if (item && typeof item === 'object' && item.id) {
        if (item.configured !== false) {
          const normalized: ConcreteProviderId =
            item.id === 'local' ? 'local_llama' : item.id;
          if (normalized !== 'mock') {
            configured.add(normalized);
          }
        }
      }
    }
    return configured;
  }

  if (availableProviders && typeof availableProviders === 'object') {
    for (const [key, isAvail] of Object.entries(availableProviders)) {
      if (isAvail) {
        const normalized: ConcreteProviderId =
          key === 'local'
            ? 'local_llama'
            : (key as ConcreteProviderId);
        if (normalized !== 'mock') {
          configured.add(normalized);
        }
      }
    }
    return configured;
  }

  // Default: inspect process.env
  if (
    process.env.LOCAL_LLM_URL &&
    process.env.LOCAL_LLM_URL.trim().length > 0 &&
    process.env.LOCAL_LLM_ENABLED !== 'false'
  ) {
    configured.add('local_llama');
  }
  if (
    process.env.GEMINI_API_KEY &&
    process.env.GEMINI_API_KEY.trim().length > 0 &&
    process.env.GEMINI_API_KEY.trim() !== 'MY_GEMINI_API_KEY'
  ) {
    configured.add('gemini');
  }
  if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim().length > 0) {
    configured.add('groq');
  }
  if (
    process.env.OPENROUTER_API_KEY &&
    process.env.OPENROUTER_API_KEY.trim().length > 0
  ) {
    configured.add('openrouter');
  }
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim().length > 0) {
    configured.add('github');
  }

  return configured;
}

/**
 * Selects the optimal provider route based on task complexity tier and available providers:
 * - LOW:    prefer local SLM (`local_llama` if `LOCAL_LLM_URL` is configured) -> fast free tier (`gemini-3.5-flash-lite` -> `groq`).
 * - MEDIUM: prefer balanced free tier (`gemini` -> `groq` -> `openrouter` -> `github`).
 * - HIGH:   escalate to strongest configured provider (`gemini` -> `groq` 70B -> `openrouter` -> `github`),
 *           falling back to `mock` only when no live providers are configured.
 */
export function selectOptimalProviderRoute(
  tier: ComplexityTier,
  availableProviders?:
    | AvailableProviderInput[]
    | Partial<Record<ConcreteProviderId | 'local', boolean>>
): OptimalProviderRoute {
  const configured = resolveConfiguredProviders(availableProviders);

  const priorityOrderByTier: Record<ComplexityTier, ConcreteProviderId[]> = {
    LOW: ['local_llama', 'gemini', 'groq', 'openrouter', 'github'],
    MEDIUM: ['gemini', 'groq', 'openrouter', 'github', 'local_llama'],
    HIGH: ['gemini', 'groq', 'openrouter', 'github'],
  };

  const order = priorityOrderByTier[tier] || priorityOrderByTier.MEDIUM;
  const fallbackChain = order.filter((p) => configured.has(p));

  if (fallbackChain.length === 0) {
    return {
      tier,
      preferredProvider: 'mock',
      provider: 'mock',
      preferredModel: DEFAULT_MODEL_BY_PROVIDER.mock,
      model: DEFAULT_MODEL_BY_PROVIDER.mock,
      fallbackChain: ['mock'],
      reason: `No live providers configured for ${tier} tier; falling back to deterministic mock`,
    };
  }

  const chosen = fallbackChain[0];
  const chosenModel = DEFAULT_MODEL_BY_PROVIDER[chosen];

  return {
    tier,
    preferredProvider: chosen,
    provider: chosen,
    preferredModel: chosenModel,
    model: chosenModel,
    fallbackChain,
    reason: `Selected ${chosen} (${chosenModel}) for ${tier} complexity tier (chain: ${fallbackChain.join(' -> ')})`,
  };
}

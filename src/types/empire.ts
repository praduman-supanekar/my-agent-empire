export type AgentRole =
  | 'MAIN_COORDINATOR'
  | 'RESEARCH_AGENT'
  | 'CODING_AGENT'
  | 'DEBUGGING_AGENT'
  | 'TESTING_AGENT'
  | 'SECURITY_AUDIT_AGENT'
  | 'DOCUMENTATION_AGENT';

export interface AgentMetadata {
  role: AgentRole;
  name: string;
  readOnly: boolean;
  canExecuteShell: boolean;
  allowedScopeDescription: string;
  description: string;
}

export const SEVEN_AGENTS: Record<AgentRole, AgentMetadata> = {
  MAIN_COORDINATOR: {
    role: 'MAIN_COORDINATOR',
    name: 'Main Coordinator Agent',
    readOnly: true,
    canExecuteShell: false,
    allowedScopeDescription: 'DAG orchestration, conflict tracking, final report synthesis',
    description:
      'Breaks user goals into a Task DAG, dispatches max 2–3 independent workers in parallel, tracks progress, detects file conflicts, reviews outputs, and writes the final report.',
  },
  RESEARCH_AGENT: {
    role: 'RESEARCH_AGENT',
    name: 'Research Agent',
    readOnly: true,
    canExecuteShell: false,
    allowedScopeDescription: 'Read-only repository analysis (no file writes, no shell execution)',
    description:
      'Analyzes repo files, architecture, and symbols. Strictly READ-ONLY: zero file writes and zero shell execution.',
  },
  CODING_AGENT: {
    role: 'CODING_AGENT',
    name: 'Coding Agent',
    readOnly: false,
    canExecuteShell: false,
    allowedScopeDescription: 'Assigned write_paths only (requires SHA-256 file claim)',
    description:
      'Implements features and patches strictly inside assigned write_paths after acquiring an optimistic SHA-256 file claim.',
  },
  DEBUGGING_AGENT: {
    role: 'DEBUGGING_AGENT',
    name: 'Debugging Agent',
    readOnly: false,
    canExecuteShell: false,
    allowedScopeDescription: 'Assigned write_paths only (minimal verified fixes)',
    description:
      'Diagnoses errors and stack traces, applying minimal verified fixes strictly within assigned files.',
  },
  TESTING_AGENT: {
    role: 'TESTING_AGENT',
    name: 'Testing Agent',
    readOnly: false,
    canExecuteShell: true,
    allowedScopeDescription: 'Test paths (*.test.ts, tests/**) and test runner verification',
    description:
      'Writes and runs tests strictly in test paths and reports exact raw pass/fail results without fabrication.',
  },
  SECURITY_AUDIT_AGENT: {
    role: 'SECURITY_AUDIT_AGENT',
    name: 'Security Audit Agent',
    readOnly: true,
    canExecuteShell: false,
    allowedScopeDescription: 'Read-only security & diff inspection',
    description:
      'Scans diffs and code for secrets, path traversal, command injection, and permission violations. Strictly READ-ONLY.',
  },
  DOCUMENTATION_AGENT: {
    role: 'DOCUMENTATION_AGENT',
    name: 'Documentation Agent',
    readOnly: false,
    canExecuteShell: false,
    allowedScopeDescription: 'Markdown and documentation paths (*.md, docs/**) only',
    description:
      'Updates Markdown and documentation files (*.md, docs/**) only.',
  },
};

export type TaskStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'PAUSED_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CONFLICT_BLOCKED'
  | 'STOPPED';

export type ProposedActionType =
  | 'READ_FILE'
  | 'WRITE_FILE'
  | 'DELETE_FILE'
  | 'RUN_TEST'
  | 'SHELL_CMD';

export interface ProposedAction {
  type: ProposedActionType;
  targetPath?: string;
  command?: string;
  contentSummary?: string;
  simulatedNewContent?: string;
}

export interface TaskNode {
  id: string;
  title: string;
  description: string;
  assignedAgent: Exclude<AgentRole, 'MAIN_COORDINATOR'>;
  depends_on: string[];
  read_paths: string[];
  write_paths: string[];
  status: TaskStatus;
  retries: number;
  maxRetries: number;
  proposedAction?: ProposedAction;
  outputTldr?: string;
  outputBody?: string;
  rawTestResult?: {
    passed: number;
    failed: number;
    rawOutput: string;
  };
  error?: string;
  startedAt?: string;
  completedAt?: string;
  approvalRequestId?: string;
  complexityTier?: 'LOW' | 'MEDIUM' | 'HIGH';
}

export interface FileClaim {
  path: string;
  ownerAgent: AgentRole;
  taskId: string;
  sha256Before: string;
  sha256After?: string;
  claimedAt: string;
  readers: Array<{
    agent: AgentRole;
    taskId: string;
    readSha256: string;
    readAt: string;
  }>;
}

export type MessageType =
  | 'TASK_ASSIGN'
  | 'PROGRESS'
  | 'RESULT'
  | 'BLOCKER'
  | 'FILE_CONFLICT'
  | 'STOP';

export interface BusMessage {
  id: string;
  timestamp: string;
  type: MessageType;
  fromAgent: AgentRole;
  toAgent: AgentRole | 'ALL';
  taskId?: string;
  tldr: string; // Strictly <= 200 chars
  body: string; // Strictly <= 3500 chars
}

export type RiskTier = 0 | 1 | 2 | 3;

export type RiskDecisionStatus = 'AUTO_ALLOW' | 'PAUSE_FOR_OWNER' | 'HARD_BLOCK';

export interface RiskEvaluation {
  tier: RiskTier;
  tierLabel: 'Tier 0 (Safe)' | 'Tier 1 (Low)' | 'Tier 2 (Confirm)' | 'Tier 3 (Catastrophic)';
  decision: RiskDecisionStatus;
  reason: string;
  canonicalPath?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  agent: AgentRole;
  taskId?: string;
  actionType: ProposedActionType | 'APPROVAL_DECISION' | 'EMERGENCY_STOP';
  target: string;
  tier: RiskTier;
  decision: RiskDecisionStatus | 'OWNER_APPROVED' | 'OWNER_DENIED';
  reason: string;
}

export interface OwnerApprovalRequest {
  id: string;
  taskId: string;
  agent: AgentRole;
  action: ProposedAction;
  evaluation: RiskEvaluation;
  status: 'PENDING' | 'APPROVED' | 'DENIED';
  requestedAt: string;
  resolvedAt?: string;
}

export type ProviderId =
  | 'auto'
  | 'mock'
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'github'
  | 'local_llama';

export interface ProviderUsageMetrics {
  provider: Exclude<ProviderId, 'auto'>;
  model: string;
  requests: number;
  failures: number;
  failovers: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cooldownUntil?: number;
  lastError?: string;
  configured: boolean;
}

export interface OrchestratorState {
  runId: string;
  goal: string;
  workspaceDir: string;
  workspaceFiles?: string[];
  status: 'IDLE' | 'RUNNING' | 'PAUSED_APPROVAL' | 'COMPLETED' | 'STOPPED' | 'FAILED';
  selectedProvider: ProviderId;
  selectedModel: string;
  maxParallelWorkers: number;
  activeWorkerCount: number;
  tasks: TaskNode[];
  fileClaims: Record<string, FileClaim>;
  virtualFiles: Record<string, { content: string; sha256: string; updatedAt: string }>;
  messages: BusMessage[];
  auditLog: AuditLogEntry[];
  pendingApprovals: OwnerApprovalRequest[];
  finalReport?: string;
  latestProofHash?: string;
  latestProofPath?: string;
  createdAt: string;
  updatedAt: string;
}

import type { AgentRole, ProposedAction, ProviderId } from '../types/empire';
import { SEVEN_AGENTS } from '../types/empire';
import { evaluateRiskGate, redactSecrets } from '../security/riskGate';
import { generateRepoMap } from '../tools/repoMap';
import { diffSnapshot, listSnapshots } from '../tools/snapshotStore';
import type { WorkspaceToolEngine } from '../tools/workspaceTools';
import type { EmpireOrchestrator } from '../orchestrator/dagEngine';

export interface A2AAgentSkill {
  id: string;
  name: string;
  role: AgentRole;
  description: string;
  readOnly: boolean;
  tags: string[];
}

export interface A2AAgentCard {
  name: string;
  description: string;
  version: string;
  protocolVersion: string;
  url: string;
  endpoints: {
    tasks: string;
    mcp: string;
    health: string;
  };
  provider: {
    organization: string;
    license: string;
  };
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    stateTransitionHistory: boolean;
    sha256OptimisticLocking: boolean;
    fourTierBlastRadiusGate: boolean;
    nodePermissionMicroSandbox: boolean;
    timeTravelSnapshots: boolean;
    mcpToolsBridge: boolean;
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: A2AAgentSkill[];
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

/**
 * Builds a Linux Foundation A2A v1.0.0 compliant Agent Card (`/.well-known/agent-card.json`)
 * advertising PocketSwarm's 7 canonical agent skills and security capabilities.
 */
export function buildA2AAgentCard(
  baseUrl: string = 'http://localhost:3000'
): A2AAgentCard {
  const cleanBase = baseUrl.replace(/\/$/, '');
  const skills: A2AAgentSkill[] = Object.values(SEVEN_AGENTS).map((agent) => ({
    id: agent.role.toLowerCase().replace(/_/g, '-'),
    name: agent.name,
    role: agent.role,
    description: `${agent.description} (${agent.allowedScopeDescription})`,
    readOnly: agent.readOnly,
    tags: [
      'pocket-swarm',
      agent.readOnly ? 'read-only' : 'scoped-writer',
      agent.role.toLowerCase(),
    ],
  }));

  return {
    name: 'PocketSwarm',
    description:
      'Lightweight 7-agent coding orchestrator with SHA-256 file locking, 4-tier blast-radius risk gating, zero-Docker Node permission sandboxing, and free-tier failover for Android Termux (ARM64) and desktop.',
    version: '3.0.0',
    protocolVersion: '1.0.0',
    url: cleanBase,
    endpoints: {
      tasks: `${cleanBase}/api/a2a/tasks`,
      mcp: `${cleanBase}/api/mcp`,
      health: `${cleanBase}/api/health`,
    },
    provider: {
      organization: 'PocketSwarm Open Source',
      license: 'MIT',
    },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
      sha256OptimisticLocking: true,
      fourTierBlastRadiusGate: true,
      nodePermissionMicroSandbox: true,
      timeTravelSnapshots: true,
      mcpToolsBridge: true,
    },
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['application/json', 'text/markdown'],
    skills,
  };
}

/**
 * Handles Linux Foundation A2A JSON-RPC 2.0 task requests (`tasks/send`, `tasks/get`)
 * on `POST /api/a2a/tasks` while enforcing workspace jail and the 4-Tier Risk Gate.
 */
export async function handleA2ATaskJsonRpc(
  request: JsonRpcRequest,
  orchestrator: EmpireOrchestrator
): Promise<JsonRpcResponse> {
  const reqId = request?.id ?? null;

  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: reqId,
      error: {
        code: -32600,
        message: 'Invalid JSON-RPC 2.0 request',
      },
    };
  }

  try {
    if (request.method === 'tasks/get') {
      const state = orchestrator.getState();
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          id: state.runId,
          status: {
            state: state.status,
            updatedAt: state.updatedAt,
          },
          goal: state.goal,
          workspaceDir: state.workspaceDir,
          tasks: state.tasks,
          finalReport: state.finalReport,
        },
      };
    }

    if (request.method === 'tasks/send') {
      const params = request.params || {};
      const messageObj = params.message as
        | { parts?: Array<{ text?: string }>; text?: string }
        | undefined;
      const goalText = (
        (typeof params.goal === 'string' ? params.goal : '') ||
        messageObj?.text ||
        messageObj?.parts?.map((p) => p.text || '').join(' ') ||
        ''
      ).trim();

      if (!goalText) {
        return {
          jsonrpc: '2.0',
          id: reqId,
          error: {
            code: -32602,
            message: 'Missing goal or message.parts[].text in tasks/send params',
          },
        };
      }

      const workspaceDir =
        typeof params.workspaceDir === 'string'
          ? params.workspaceDir
          : undefined;
      const provider =
        typeof params.provider === 'string'
          ? (params.provider as ProviderId)
          : 'mock';

      const state = await orchestrator.startGoal(goalText, {
        provider,
        workspaceDir,
      });

      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          id: state.runId,
          status: {
            state: state.status,
            updatedAt: state.updatedAt,
          },
          goal: state.goal,
          workspaceDir: state.workspaceDir,
          selectedProvider: state.selectedProvider,
          selectedModel: state.selectedModel,
          tasks: state.tasks.map((t) => ({
            id: t.id,
            assignedAgent: t.assignedAgent,
            status: t.status,
            outputTldr: t.outputTldr,
          })),
          finalReport: state.finalReport,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id: reqId,
      error: {
        code: -32601,
        message: `Unsupported A2A method: ${request.method}`,
      },
    };
  } catch (err: unknown) {
    return {
      jsonrpc: '2.0',
      id: reqId,
      error: {
        code: -32000,
        message: redactSecrets(err instanceof Error ? err.message : String(err)),
      },
    };
  }
}

export const MCP_TOOLS_CATALOG = [
  {
    name: 'repo_map',
    description:
      'Generates a zero-compile symbol repository map (JS/TS, Python, Rust) inside the workspace jail capped at maxTokens.',
    inputSchema: {
      type: 'object',
      properties: {
        maxTokens: { type: 'number', default: 1000 },
      },
    },
  },
  {
    name: 'read_file',
    description:
      'Reads a file inside the workspace jail (capped at 32 KB with 1-indexed line numbers and SHA-256 hash).',
    inputSchema: {
      type: 'object',
      required: ['relPath'],
      properties: {
        relPath: { type: 'string' },
      },
    },
  },
  {
    name: 'patch_file',
    description:
      'Applies surgical SEARCH/REPLACE edits to a file inside the workspace jail with SHA-256 optimistic lock and Pre-Save Syntax Gate.',
    inputSchema: {
      type: 'object',
      required: ['relPath', 'edits'],
      properties: {
        relPath: { type: 'string' },
        expectedBaseSha256: { type: 'string' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            required: ['search', 'replace'],
            properties: {
              search: { type: 'string' },
              replace: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'snapshot_diff',
    description:
      'Lists SHA-256 content-addressed snapshots or computes added/modified/deleted diff against a snapshot stepId.',
    inputSchema: {
      type: 'object',
      properties: {
        stepId: { type: 'string' },
      },
    },
  },
  {
    name: 'risk_check',
    description:
      'Evaluates a proposed file or shell action through PocketSwarm 4-Tier Blast-Radius Risk Gate.',
    inputSchema: {
      type: 'object',
      required: ['actionType'],
      properties: {
        agent: { type: 'string', default: 'CODING_AGENT' },
        actionType: {
          type: 'string',
          enum: ['READ_FILE', 'WRITE_FILE', 'RUN_TEST', 'SHELL_CMD'],
        },
        targetPath: { type: 'string' },
        command: { type: 'string' },
      },
    },
  },
];

/**
 * Mini MCP JSON-RPC 2.0 Server/Bridge (`POST /api/mcp` & `node cli.mjs --mcp-stdio`).
 * Supports `initialize`, `tools/list`, and `tools/call` strictly guarded by the 4-Tier Risk Gate and Workspace Jail.
 */
export function handleMcpJsonRpc(
  request: JsonRpcRequest,
  toolEngine: WorkspaceToolEngine
): JsonRpcResponse {
  const reqId = request?.id ?? null;

  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: reqId,
      error: {
        code: -32600,
        message: 'Invalid JSON-RPC 2.0 request',
      },
    };
  }

  if (request.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: reqId,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: {
          name: 'pocket-swarm-mcp',
          version: '3.0.0',
        },
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
      },
    };
  }

  if (request.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: reqId,
      result: {
        tools: MCP_TOOLS_CATALOG,
      },
    };
  }

  if (request.method === 'tools/call') {
    const params = request.params || {};
    const toolName = String(params.name || '');
    const args = (params.arguments || {}) as Record<string, unknown>;
    const workspaceDir = toolEngine.getWorkspaceDir();

    try {
      if (toolName === 'repo_map') {
        const maxTokens =
          typeof args.maxTokens === 'number' ? args.maxTokens : 1000;
        const mapRes = generateRepoMap(workspaceDir, { maxTokens });
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(mapRes),
              },
            ],
            isError: false,
            data: mapRes,
          },
        };
      }

      if (toolName === 'read_file') {
        const relPath = String(args.relPath || args.path || '');
        const risk = evaluateRiskGate({
          agent: 'RESEARCH_AGENT',
          action: { type: 'READ_FILE', targetPath: relPath },
          assignedReadPaths: ['**'],
          assignedWritePaths: [],
          workspaceRoot: workspaceDir,
        });
        if (risk.decision === 'HARD_BLOCK') {
          return {
            jsonrpc: '2.0',
            id: reqId,
            error: {
              code: -32003,
              message: `Tier 3 Risk Gate Hard Block: ${risk.reason}`,
              data: risk,
            },
          };
        }
        const readRes = toolEngine.read_file(relPath);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [{ type: 'text', text: readRes.numberedContent }],
            isError: false,
            data: readRes,
          },
        };
      }

      if (toolName === 'patch_file') {
        const relPath = String(args.relPath || args.path || '');
        const edits = Array.isArray(args.edits)
          ? (args.edits as Array<{ search: string; replace: string }>)
          : [];
        const expectedBaseSha256 =
          typeof args.expectedBaseSha256 === 'string'
            ? args.expectedBaseSha256
            : undefined;

        const risk = evaluateRiskGate({
          agent: 'CODING_AGENT',
          action: { type: 'WRITE_FILE', targetPath: relPath },
          assignedReadPaths: [relPath],
          assignedWritePaths: [relPath],
          workspaceRoot: workspaceDir,
        });
        if (risk.decision === 'HARD_BLOCK') {
          return {
            jsonrpc: '2.0',
            id: reqId,
            error: {
              code: -32003,
              message: `Tier 3 Risk Gate Hard Block: ${risk.reason}`,
              data: risk,
            },
          };
        }

        const patchRes = toolEngine.patchFile({
          relPath,
          edits,
          expectedBaseSha256,
          agent: 'CODING_AGENT',
          taskId: 'mcp-patch',
          assignedWritePaths: [relPath],
        });

        if (!patchRes.ok) {
          return {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              content: [
                {
                  type: 'text',
                  text: patchRes.conflictReason || 'Patch failed',
                },
              ],
              isError: true,
              data: patchRes,
            },
          };
        }

        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [
              {
                type: 'text',
                text: `Applied ${patchRes.appliedEditsCount} surgical edit(s) to ${patchRes.relPath} (new SHA-256: ${patchRes.newSha256})`,
              },
            ],
            isError: false,
            data: patchRes,
          },
        };
      }

      if (toolName === 'snapshot_diff') {
        const stepId = typeof args.stepId === 'string' ? args.stepId.trim() : '';
        if (!stepId) {
          const steps = listSnapshots(workspaceDir);
          return {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(steps) }],
              isError: false,
              data: steps,
            },
          };
        }
        const diff = diffSnapshot(workspaceDir, stepId);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [{ type: 'text', text: diff.summary }],
            isError: false,
            data: diff,
          },
        };
      }

      if (toolName === 'risk_check') {
        const agent = (args.agent as AgentRole) || 'CODING_AGENT';
        const actionType =
          (args.actionType as ProposedAction['type']) || 'READ_FILE';
        const targetPath =
          typeof args.targetPath === 'string' ? args.targetPath : undefined;
        const command =
          typeof args.command === 'string' ? args.command : undefined;

        const evaluation = evaluateRiskGate({
          agent,
          action: {
            type: actionType,
            targetPath,
            command,
          },
          assignedReadPaths: targetPath ? [targetPath] : ['src/**'],
          assignedWritePaths: targetPath ? [targetPath] : ['src/**'],
          workspaceRoot: workspaceDir,
        });

        if (evaluation.decision === 'HARD_BLOCK') {
          return {
            jsonrpc: '2.0',
            id: reqId,
            error: {
              code: -32003,
              message: `Tier 3 Catastrophic Hard Block: ${evaluation.reason}`,
              data: evaluation,
            },
          };
        }

        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [{ type: 'text', text: JSON.stringify(evaluation) }],
            isError: false,
            data: evaluation,
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id: reqId,
        error: {
          code: -32601,
          message: `Unknown MCP tool: ${toolName}`,
        },
      };
    } catch (err: unknown) {
      return {
        jsonrpc: '2.0',
        id: reqId,
        error: {
          code: -32000,
          message: redactSecrets(
            err instanceof Error ? err.message : String(err)
          ),
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id: reqId,
    error: {
      code: -32601,
      message: `Unsupported MCP method: ${request.method}`,
    },
  };
}

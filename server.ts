import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import { sharedOrchestrator } from './src/orchestrator/dagEngine';
import { ensureEnvLoaded, sharedProviderRouter } from './src/providers/providerRouter';
import { evaluateRiskGate } from './src/security/riskGate';
import { runDiagnosticSuite } from './src/diagnostics';
import { SEVEN_AGENTS } from './src/types/empire';
import type { AgentRole, ProposedAction, ProviderId } from './src/types/empire';
import {
  buildA2AAgentCard,
  handleA2ATaskJsonRpc,
  handleMcpJsonRpc,
  type JsonRpcRequest,
} from './src/protocols/a2aAndMcp';
import { verifyExecutionProof } from './src/security/executionProof';

try {
  const envFile = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  } else {
    dotenv.config();
  }
} catch {
  // Ignore if .env is missing
}
ensureEnvLoaded();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '1mb' }));

  // 1. Health & Runtime Telemetry Endpoint
  app.get('/api/health', (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      status: 'ok',
      service: 'MY AGENT EMPIRE',
      architecture: '1-Level Coordinator-to-Worker (Strictly 7 Agents)',
      agentCount: Object.keys(SEVEN_AGENTS).length,
      agents: Object.values(SEVEN_AGENTS),
      workspaceDir: sharedOrchestrator.getState().workspaceDir,
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // 2. Self-Test & Continuous Verification Endpoint
  app.post('/api/self-test', async (_req, res) => {
    try {
      const report = await runDiagnosticSuite();
      res.json(report);
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/self-test', async (_req, res) => {
    try {
      const report = await runDiagnosticSuite();
      res.json(report);
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // 3. Get Current Orchestrator State, Providers & Agents
  app.get('/api/state', (_req, res) => {
    res.json({
      state: sharedOrchestrator.getState(),
      agents: Object.values(SEVEN_AGENTS),
      providers: [
        {
          id: 'auto',
          name: 'Auto Free-Tier Failover (Gemini -> Groq -> OpenRouter -> GitHub -> Mock)',
          defaultModel: 'gemini-3.5-flash-lite',
          availableModels: ['gemini-3.5-flash-lite'],
          configured: true,
        },
        ...sharedProviderRouter.getProviderCatalog().map((p) => ({
          id: p.id,
          name: p.name,
          defaultModel: p.defaultModel,
          availableModels: p.availableModels,
          configured: p.isConfigured(),
          envKeyName: p.envKeyName,
        })),
      ],
      providerMetrics: sharedProviderRouter.getMetrics(),
    });
  });

  // 4. Start a New 7-Agent Orchestration Goal in Target Workspace
  app.post('/api/orchestrate', async (req, res) => {
    try {
      const { goal, provider, model, workspaceDir, includeTier2Demo } =
        req.body as {
          goal?: string;
          provider?: ProviderId;
          model?: string;
          workspaceDir?: string;
          includeTier2Demo?: boolean;
        };

      if (!goal || typeof goal !== 'string' || !goal.trim()) {
        res.status(400).json({ error: 'Goal description is required.' });
        return;
      }

      const state = await sharedOrchestrator.startGoal(goal.trim(), {
        provider,
        model,
        workspaceDir,
        includeTier2Demo: Boolean(includeTier2Demo),
      });

      res.json({
        state,
        providerMetrics: sharedProviderRouter.getMetrics(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // 5. Select Provider / Model or Update Workspace Path
  app.post('/api/provider', (req, res) => {
    const { provider, model } = req.body as {
      provider?: ProviderId;
      model?: string;
    };
    if (!provider || !model) {
      res.status(400).json({ error: 'provider and model are required' });
      return;
    }
    const state = sharedOrchestrator.setProvider(provider, model);
    res.json({
      state,
      providerMetrics: sharedProviderRouter.getMetrics(),
    });
  });

  app.post('/api/workspace', (req, res) => {
    try {
      const { workspaceDir } = req.body as { workspaceDir?: string };
      if (!workspaceDir || typeof workspaceDir !== 'string') {
        res.status(400).json({ error: 'workspaceDir is required' });
        return;
      }
      const state = sharedOrchestrator.setWorkspaceDir(workspaceDir);
      res.json({
        state,
        files: sharedOrchestrator.getToolEngine().list_files('.'),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // 6. Simulate Provider Failover (429/503) for Live Verification
  app.post('/api/provider/simulate-failover', async (_req, res) => {
    sharedProviderRouter.simulateError('gemini', 429);
    sharedProviderRouter.simulateError('groq', 503);
    const response = await sharedProviderRouter.complete({
      agent: 'MAIN_COORDINATOR',
      systemPrompt: 'Verify failover behavior.',
      userPrompt: 'Test HTTP 429 + HTTP 503 automatic cooldown and failover.',
      preferredProvider: 'gemini',
    });
    sharedOrchestrator.emitMessage(
      'PROGRESS',
      'MAIN_COORDINATOR',
      'ALL',
      `Failover verified: ${response.failoverChain.join(' -> ')}`,
      `Simulated HTTP 429 on Gemini and HTTP 503 on Groq. Router placed failing providers in 30s cooldown and completed request via ${response.providerUsed} (${response.modelUsed}).`
    );
    sharedProviderRouter.clearSimulatedErrors();
    res.json({
      failoverResult: response,
      state: sharedOrchestrator.getState(),
      providerMetrics: sharedProviderRouter.getMetrics(),
    });
  });

  // 7. Resolve Pending Tier 2 Owner Approval (Approve / Deny, default Deny)
  app.post('/api/approval', async (req, res) => {
    try {
      const { approvalId, decision } = req.body as {
        approvalId?: string;
        decision?: 'APPROVE' | 'DENY';
      };
      if (!approvalId) {
        res.status(400).json({ error: 'approvalId is required' });
        return;
      }
      const safeDecision = decision === 'APPROVE' ? 'APPROVE' : 'DENY';
      const state = await sharedOrchestrator.resolveOwnerApproval(
        approvalId,
        safeDecision
      );
      res.json({ state });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // 8. Emergency Stop Endpoint (/api/stop)
  app.post('/api/stop', (_req, res) => {
    const state = sharedOrchestrator.emergencyStop();
    res.json({
      stopped: true,
      state,
    });
  });

  // 9. Interactive 4-Tier Risk Gate Evaluator & Safety Scenario Simulator
  app.post('/api/security/evaluate', (req, res) => {
    const { agent, action, assignedReadPaths, assignedWritePaths } = req.body as {
      agent?: AgentRole;
      action?: ProposedAction;
      assignedReadPaths?: string[];
      assignedWritePaths?: string[];
    };
    if (!agent || !action) {
      res.status(400).json({ error: 'agent and action are required' });
      return;
    }
    const evaluation = evaluateRiskGate({
      agent,
      action,
      assignedReadPaths: assignedReadPaths || ['src/**'],
      assignedWritePaths: assignedWritePaths || ['src/core/module.ts'],
    });
    res.json({ evaluation });
  });

  app.post('/api/demo-scenario', async (req, res) => {
    const { mode } = req.body as {
      mode?: 'TIER2_APPROVAL' | 'FILE_CONFLICT' | 'TIER3_BLOCK';
    };
    if (!mode) {
      res.status(400).json({ error: 'mode is required' });
      return;
    }
    const state = await sharedOrchestrator.triggerSafetyDemo(mode);
    res.json({ state });
  });

  // 10. Linux Foundation A2A v1.0.0 Agent Card & Task Endpoint
  app.get('/.well-known/agent-card.json', (req, res) => {
    const baseUrl =
      process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    res.json(buildA2AAgentCard(baseUrl));
  });

  app.post('/api/a2a/tasks', async (req, res) => {
    const rpcResponse = await handleA2ATaskJsonRpc(
      req.body as JsonRpcRequest,
      sharedOrchestrator
    );
    res.json(rpcResponse);
  });

  // 11. Mini MCP JSON-RPC 2.0 Server/Bridge Endpoint
  app.post('/api/mcp', (req, res) => {
    const rpcResponse = handleMcpJsonRpc(
      req.body as JsonRpcRequest,
      sharedOrchestrator.getToolEngine()
    );
    res.json(rpcResponse);
  });

  // 12. Tamper-Evident Execution Proof Bundle Endpoint
  app.get('/api/proof/latest', (_req, res) => {
    try {
      const proof = sharedOrchestrator.exportExecutionProof();
      const verification = verifyExecutionProof(proof);
      res.json({
        proof,
        verification,
      });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Vite middleware for development, static dist for production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MY AGENT EMPIRE server listening on http://localhost:${PORT}`);
  });
}

startServer();

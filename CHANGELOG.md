# Changelog

All notable changes to **PocketSwarm** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-08

### Added (Zero-Docker Runtime Sandboxing, A2A + MCP Protocol Interoperability, Hybrid Complexity Router & Tamper-Evident Execution Proofs)
- **Zero-Docker Node Native Permission Micro-Sandbox (`src/security/nodeSandbox.ts`)**:
  - Auto-detects Node major version (`getNodePermissionFlag()`): uses `--permission` on Node >= 24 (Android Termux LTS) and `--experimental-permission` on Node 20–23.
  - Executes untrusted generated JS/MJS test scripts inside a deny-by-default Node permission sandbox (`--allow-fs-read=<resolvedWorkspaceDir>`) with zero access to `$HOME`, `~/.ssh`, `~/.termux`, or files outside `workspaceDir` (`ERR_ACCESS_DENIED`), without granting `--allow-child-process` or `--allow-worker`.
  - Wired into `WorkspaceToolEngine.runSandboxedTest()`, `runAutoRepairLoop` (`src/orchestrator/autoRepair.ts`), and `TESTING_AGENT` (`src/orchestrator/dagEngine.ts`).
- **Linux Foundation A2A v1.0.0 Agent Card & JSON-RPC Task Endpoint (`src/protocols/a2aAndMcp.ts`, `server.ts`)**:
  - Serves `GET /.well-known/agent-card.json` via `buildA2AAgentCard(baseUrl)` exposing `name: "PocketSwarm"`, `version: "3.0.0"`, `protocolVersion: "1.0.0"`, capabilities, and all 7 specialized agent skills.
  - Serves `POST /api/a2a/tasks` (`tasks/send` and `tasks/get` JSON-RPC 2.0) to dispatch coding goals and inspect DAG execution state from any A2A-compatible agent client.
- **Model Context Protocol (MCP) JSON-RPC 2.0 Server Bridge (`src/protocols/a2aAndMcp.ts`, `server.ts`, `cli.mjs`)**:
  - Implements `handleMcpJsonRpc(request, toolEngine)` supporting `initialize`, `tools/list` (`repo_map`, `read_file`, `patch_file`, `snapshot_diff`, `risk_check`), and `tools/call` guarded by the 4-Tier Blast-Radius Risk Gate and workspace jail.
  - Available over HTTP at `POST /api/mcp` and over stdio via `node cli.mjs --mcp-stdio [--workspace <dir>]`.
- **Hybrid Complexity-Aware Router (`src/providers/complexityRouter.ts`)**:
  - Exports `classifyTaskComplexity` (`LOW` | `MEDIUM` | `HIGH`) and `selectOptimalProviderRoute`: routes `LOW` tasks (Documentation, simple single-file summary/edit with `retryCount === 0`) to local SLM (`local_llama`) -> fast free tier (`gemini-3.5-flash-lite` -> `groq`); `MEDIUM` tasks to balanced free tier (`gemini` -> `groq` -> `openrouter`); and `HIGH` tasks (Main Coordinator DAG planning, Security Audit, multi-file debugging, or `retryCount >= 1` escalation) to the strongest configured provider.
- **Tamper-Evident Execution Proof Bundle (`src/security/executionProof.ts`)**:
  - Zero-dependency `node:crypto` SHA-256 hash-chained receipt (`generateExecutionProof` & `verifyExecutionProof`): hashes workspace files, builds a hash-chained step log (`stepHash = sha256(prevHash + canonicalJson(step))`), computes `rootProofHash`, and writes `<workspaceDir>/.pocket-swarm/proof-<runId>.json` atomically.
  - CLI commands `node cli.mjs --export-proof --workspace <dir>` and `node cli.mjs --verify-proof <path>`, plus `GET /api/proof/latest` in `server.ts`.

## [2.0.0] - 2026-12-07

### Added (Phase 2C — Context Compaction, Lean Cleanup & Public Launch Polish)
- **Pi-Style Token-Budget Context Compaction (`src/orchestrator/compaction.ts`)**:
  - Inspired by `earendil-works/pi`: estimates message history tokens (~4 chars/token) and preserves the newest `keepRecentCount` (default `6`) messages when total tokens exceed `maxTokens` (default `6,000`).
  - Never splits a `TASK_ASSIGN` / `RESULT` pair or `FILE_CONFLICT` alert from its context, summarizing older turns into a single compact `PROGRESS` summary entry (`Goal`, `Completed Tasks`, `Active Decisions`, `Files Touched`, `Blockers`).
  - Wired into Main Coordinator and Worker prompts in `src/orchestrator/dagEngine.ts` to protect free-tier TPM quotas and mobile RAM during long sessions.
- **Lean Dependency Cleanup**:
  - Removed unused `@google/genai` SDK dependency (since `providerRouter.ts` uses zero-dependency native `fetch` adapters directly), shrinking Android Termux `npm install` footprint.
- **v2.0.0 Documentation & Hardware Benchmarks**:
  - Updated `README.md` with verified Samsung Galaxy A17 5G (`android/arm64`, Node `v24.17.0`, `81.9 MB RSS`, `12.9 MB V8 Heap`) benchmarks and 5 core v2.0 engineering breakthroughs.

## [1.2.0] - 2026-12-07

### Added (Phase 2B — Crash-Safe Time-Travel Snapshots & Closed-Loop Auto-Repair)
- **Crash-Safe SHA-256 Content-Addressed Snapshot Store (`src/tools/snapshotStore.ts`)**:
  - Deduplicated file blob store under `<workspaceDir>/.pocket-swarm/snapshots/blobs/<sha256>` with atomic step manifests (`steps.json`).
  - Zero shadow-git side effects: never touches, renames, or locks the user's `.git` directory and works identically in non-Git folders.
  - Exported `captureSnapshot`, `listSnapshots`, `diffSnapshot`, and `restoreSnapshot` plus CLI commands (`--history`, `--diff <stepId>`, `--undo <stepId>`).
- **Closed-Loop Auto-Repair Debugger (`src/orchestrator/autoRepair.ts`)**:
  - Integrates `TESTING_AGENT` and `DEBUGGING_AGENT` to parse failing `node --test` output, capture a `pre-repair` snapshot before each attempt (max 2 cycles), apply surgical `SEARCH/REPLACE` patches guarded by `syntaxGate`, and re-run `node --test`.
  - **Automatic Safety Rollback**: Automatically restores the pre-repair snapshot if a bad repair increases test failures or fails syntax validation.

## [1.1.0] - 2026-12-07

### Added (Phase 2A — Precision & Token-Saving Engine)
- **Zero-Compile Symbol Repo-Map (`src/tools/repoMap.ts`)**:
  - Aider-inspired workspace walker extracting JS/TS (`export function`, `function`, `class`, `interface`, `type`, `export const`), Python (`def`, `class`), and Rust (`fn`, `struct`, `enum`) symbol definitions with 1-indexed line numbers.
  - Cross-file import and symbol reference ranking strictly capped at `maxTokens` (default `1,000` tokens) and injected into Main Coordinator and Worker prompts.
- **Surgical `SEARCH/REPLACE` Patch Engine (`src/tools/patchEngine.ts`)**:
  - `applySurgicalPatch()` and `WorkspaceToolEngine.patchFile()` / `patch_file()` supporting exact substring matching and line-trimmed whitespace-normalized fallback.
  - Cleanly rejects missing or ambiguous (multiple occurrence) `search` blocks without corrupting files while enforcing SHA-256 optimistic file locking.
- **ACI Pre-Save Syntax Gate (`src/tools/syntaxGate.ts`)**:
  - SWE-agent-inspired synchronous pre-save syntax validator (`validateSyntaxBeforeSave`) using `JSON.parse` for `.json` and TypeScript's `ts.createSourceFile` parser diagnostics for `.js`/`.mjs`/`.cjs`/`.ts`/`.tsx` (<10ms on Termux, zero child processes).
  - Blocks saving broken syntax before disk write so the original file on disk stays untouched, while allowing fixes that reduce error count on pre-existing broken files.

## [1.0.0] - 2026-12-07

### Added
- **One-Level 7-Agent Architecture**:
  - `MAIN_COORDINATOR`: Decomposes coding goals into a topological Task DAG (`depends_on`, `read_paths`, `write_paths`), dispatches up to 3 concurrent workers, resolves file claims, and synthesizes final reports.
  - `RESEARCH_AGENT` (Read-Only): Repository file and symbol analysis with zero write or shell permissions.
  - `CODING_AGENT`: Scoped feature implementation with SHA-256 optimistic file locking.
  - `DEBUGGING_AGENT`: Edge-case verification and minimal bug-fix patching.
  - `TESTING_AGENT`: Automated `node:test` generation and real `node --test` execution with raw pass/fail telemetry.
  - `SECURITY_AUDIT_AGENT` (Read-Only): Secret leak, path-traversal, and diff auditor.
  - `DOCUMENTATION_AGENT`: Scoped Markdown (`*.md`, `docs/**`) synchronization.
- **Real Workspace Tool Engine (`src/tools/workspaceTools.ts`)**:
  - Canonical path jailing (`fs.realpathSync` / `path.resolve`) blocking `../`, symlink escapes, and protected paths (`/`, `$HOME`, `~/.ssh`, `~/.termux`, `.env`).
  - SHA-256 optimistic concurrency control (`file_claims`) preventing silent overwrites across concurrent workers.
  - Scrubbed child process environment stripping `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, and `GITHUB_TOKEN` before running tests or shell commands.
- **4-Tier Blast-Radius Risk Gate (`src/security/riskGate.ts`)**:
  - Tier 0 (Read-Only) & Tier 1 (Scoped In-Workspace Edits): Auto-allowed with audit logging.
  - Tier 2 (High Blast Radius, e.g., `git push`, `npm install`, out-of-scope writes): Pauses task for explicit Owner Approval (`[y/N]`, default Deny).
  - Tier 3 (Catastrophic, e.g., `rm -rf /`, `curl | sh`, `.env` or `~/.termux` access): Hard-blocked immediately.
- **Free-Tier Multi-Provider Router (`src/providers/providerRouter.ts`)**:
  - Native `fetch` adapters for Google Gemini (`gemini-3.5-flash-lite`), Groq (`llama-3.3-70b-versatile`), OpenRouter Free (`:free` models), GitHub Models (`gpt-4o-mini`), Local `llama.cpp`, and zero-key Mock mode.
  - Automatic 60-second cooldown and failover on HTTP 429/5xx errors.
- **Interactive Termux CLI (`cli.mjs`) & Real Benchmark (`src/bench.ts`)**:
  - Narrow-screen 40-column interactive terminal menu for Android Termux plus flag-driven headless mode (`--goal`, `--workspace`, `--provider`, `--test`, `--status`, `--stop`).
  - Real runtime benchmark script (`npm run bench`) measuring RSS/Heap memory, Risk Gate throughput, and 7-agent DAG latency.

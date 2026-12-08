<a id="readme-top"></a>

<div align="center">

<img src="./assets/hero-banner.svg" alt="PocketSwarm — 7-Agent Coding Swarm for Android Termux and Desktop" width="100%" />

<br />

### **Bounded 7-Agent Coding Swarm · Zero Docker · 72 MB RAM · Cryptographically Verifiable on Android Termux & Desktop**

<p align="center">
  <a href="https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml">
    <img src="https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml/badge.svg" alt="GitHub Actions CI" />
  </a>
  <a href="./CHANGELOG.md">
    <img src="https://img.shields.io/badge/RELEASE-v3.1.0-00E5FF?style=for-the-badge&labelColor=080E24" alt="Release v3.1.0" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/LICENSE-MIT-8B5CF6?style=for-the-badge&labelColor=080E24" alt="MIT License" />
  </a>
  <a href="https://nodejs.org/">
    <img src="https://img.shields.io/badge/NODE.JS-22%2B%20%7C%2024%2B-339933?style=for-the-badge&labelColor=080E24" alt="Node.js 22+ and 24+" />
  </a>
  <a href="#7-verified-performance--testing">
    <img src="https://img.shields.io/badge/TERMUX-ARM64%20VERIFIED%20(72%20MB%20RSS)-10B981?style=for-the-badge&labelColor=080E24" alt="Termux ARM64 Verified" />
  </a>
  <a href="#7-verified-performance--testing">
    <img src="https://img.shields.io/badge/TESTS-20%2F20%20PASSING-22C55E?style=for-the-badge&labelColor=080E24" alt="20/20 Tests Passing" />
  </a>
  <a href="#10-quick-start--usage-termux--desktop">
    <img src="https://img.shields.io/badge/COST-%240%20%2F%20%E2%82%B90%20FREE--TIER-F59E0B?style=for-the-badge&labelColor=080E24" alt="Cost $0 / ₹0 Free-Tier" />
  </a>
</p>

<p align="center">
  <a href="#2-project-overview">Overview</a> •
  <a href="#3-feature-showcase">10 Breakthroughs</a> •
  <a href="#4-system-architecture-diagram">Architecture</a> •
  <a href="#7-verified-performance--testing">Benchmarks (20/20)</a> •
  <a href="#10-quick-start--usage-termux--desktop">Quick Start</a> •
  <a href="#11-4-tier-security--governance-matrix">Security Matrix</a> •
  <a href="#9-interactive-roadmap">Roadmap</a>
</p>

</div>

<img src="./assets/divider.svg" alt="" width="100%" />

## 2. Project Overview

**PocketSwarm** is a deterministic, one-level **7-agent software engineering orchestrator** engineered from the ground up to execute safely inside a **6 GB RAM Android smartphone (`android/arm64` Termux)** or any desktop workstation without Docker, native C++ compiler toolchains, or paid API lock-in.
Every file edit, test run, and tool invocation is governed by **SHA-256 optimistic concurrency locks**, a **Pre-Save ACI Syntax Gate**, a **Zero-Docker Node 24 `--permission` micro-sandbox**, **crash-safe content-addressed time-travel blobs**, and **tamper-evident SHA-256 execution proofs**.
By combining **complexity-aware routing** with **automatic free-tier failover** (`Gemini 3.5 Flash-Lite ➔ Groq Llama 3.3 70B ➔ OpenRouter :free ➔ GitHub Models ➔ Local llama.cpp ➔ Mock`), PocketSwarm delivers autonomous multi-agent coding at **$0 / ₹0 recurring cost**.

### Why PocketSwarm vs. Heavy Desktop / Docker Agents

| Engineering Dimension | **PocketSwarm (`v3.1.0`)** | Heavy Containerized Agents | Shadow-Git IDE Extensions |
| :--- | :--- | :--- | :--- |
| **Measured RAM & Runtime** | **`71.6–74.8 MB RSS` · Zero Docker · Native Node 22/24** | `1.5 GB – 4+ GB RAM` · Requires Docker daemon | `600 MB – 1.8 GB RAM` · Desktop Electron only |
| **Test Execution Isolation** | **Node Native `--permission` Sandbox (`--allow-fs-read=<ws>`)** | Heavy Linux containers (fails on unrooted Android) | Unsandboxed child shells with full `$HOME` access |
| **Time-Travel & Git Safety** | **Content-Addressed SHA-256 Blobs (Never touches `.git`)** | Full container snapshots | Shadow-git trackers that risk `.git/index.lock` |
| **Verification & Interop** | **SHA-256 Execution Proof + Linux Foundation A2A v1.0 & MCP** | Unverified logs · Proprietary schemas | No cryptographic receipts · Vendor-locked |

<img src="./assets/divider.svg" alt="" width="100%" />

## 3. Feature Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>1. 🧠 7-Agent Bounded One-Level DAG</h3>
      <p><code>src/orchestrator/dagEngine.ts</code> · <code>src/types/empire.ts</code></p>
      <p>Strictly bounded <strong>1 Coordinator + 6 Specialized Workers</strong> (<code>RESEARCH</code>, <code>CODING</code>, <code>DEBUGGING</code>, <code>TESTING</code>, <code>SECURITY_AUDIT</code>, <code>DOCUMENTATION</code>). Workers never recursively spawn sub-agents, eliminating runaway token loops while capping concurrency at 3 parallel workers and persisted state at <code>./data/state.json</code>.</p>
    </td>
    <td width="50%" valign="top">
      <h3>2. 🛡️ Zero-Docker Node 24 <code>--permission</code> Sandbox</h3>
      <p><code>src/security/nodeSandbox.ts</code></p>
      <p>Auto-detects Node 24+ (<code>--permission</code>) and Node 20–23 (<code>--experimental-permission</code>) to run untrusted generated test scripts with <code>--allow-fs-read=&lt;workspaceDir&gt;</code> only, zero <code>--allow-child-process</code> or <code>--allow-worker</code> flags, and scrubbed API key env vars. Out-of-workspace reads fail immediately with <code>ERR_ACCESS_DENIED</code>.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>3. 🌐 Linux Foundation A2A v1.0.0 &amp; MCP Bridge</h3>
      <p><code>src/protocols/a2aAndMcp.ts</code> · <code>server.ts</code> · <code>cli.mjs</code></p>
      <p>Zero-dependency open agent interoperability. Publishes a compliant A2A v1.0.0 Agent Card at <code>GET /.well-known/agent-card.json</code>, dispatches JSON-RPC 2.0 tasks at <code>POST /api/a2a/tasks</code>, and exposes an MCP server over HTTP (<code>POST /api/mcp</code>) and stdio (<code>node cli.mjs --mcp-stdio</code>).</p>
    </td>
    <td width="50%" valign="top">
      <h3>4. 🗺️ Zero-Compile Repo-Map &amp; <code>SEARCH/REPLACE</code></h3>
      <p><code>src/tools/repoMap.ts</code> · <code>src/tools/patchEngine.ts</code></p>
      <p>Aider-inspired pure TypeScript symbol extractor (zero C++ <code>tree-sitter</code> gyp compilation). Extracts JS/TS, Python, and Rust symbol signatures with 1-indexed line numbers ranked by cross-file reference frequency inside a strict ~1,000-token cap, paired with exact and whitespace-normalized surgical patching.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>5. ⚡ ACI Pre-Save Syntax Gate (&lt;10 ms)</h3>
      <p><code>src/tools/syntaxGate.ts</code></p>
      <p>SWE-agent ACI-inspired synchronous syntax validator using Node's native <code>module.stripTypeScriptTypes</code>, <code>vm.Script</code>, and <code>JSON.parse</code>. Rejects malformed <code>.js</code>/<code>.mjs</code>/<code>.cjs</code>/<code>.ts</code>/<code>.tsx</code>/<code>.json</code> edits <strong>before</strong> writing to disk so the existing file on disk remains 100% intact.</p>
    </td>
    <td width="50%" valign="top">
      <h3>6. ⏪ Crash-Safe SHA-256 Time-Travel Snapshots</h3>
      <p><code>src/tools/snapshotStore.ts</code></p>
      <p>Outperforms shadow-git trackers by storing deduplicated content-addressed blobs under <code>.pocket-swarm/snapshots/blobs/&lt;sha256&gt;</code> with atomic <code>steps.json</code> manifests. Never touches, renames, or locks <code>.git</code>, supporting instant <code>--history</code>, <code>--diff &lt;stepId&gt;</code>, and <code>--undo &lt;stepId&gt;</code>.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>7. 🔄 Closed-Loop Auto-Repair &amp; Safety Rollback</h3>
      <p><code>src/orchestrator/autoRepair.ts</code></p>
      <p>When <code>TESTING_AGENT</code> detects failing <code>node:test</code> assertions, <code>DEBUGGING_AGENT</code> captures a <code>pre-repair</code> snapshot, applies a surgical patch guarded by the Syntax Gate, and re-runs tests in the sandbox. If test failures increase, PocketSwarm automatically rolls back to the pre-repair snapshot.</p>
    </td>
    <td width="50%" valign="top">
      <h3>8. 🧭 Hybrid Complexity-Aware Provider Router</h3>
      <p><code>src/providers/complexityRouter.ts</code> · <code>src/providers/providerRouter.ts</code></p>
      <p>Classifies every task into <code>LOW</code>, <code>MEDIUM</code>, or <code>HIGH</code> complexity: routes <code>LOW</code> tasks (docs/summaries) to local SLMs (<code>local_llama</code>) or fast free tier (<code>gemini-3.5-flash-lite</code>), <code>MEDIUM</code> to balanced free tier, and escalates <code>HIGH</code> tasks or any task with <code>retryCount &gt;= 1</code> to 70B+ reasoning models.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>9. 🔐 Tamper-Evident SHA-256 Execution Proofs</h3>
      <p><code>src/security/executionProof.ts</code></p>
      <p>Generates a cryptographic SHA-256 hash-chained receipt (<code>stepHash = sha256(prevHash + canonicalJson(step))</code> and <code>rootProofHash</code>) over all workspace file hashes, agent steps, and test/security telemetry at <code>.pocket-swarm/proof-&lt;runId&gt;.json</code>. Verified via <code>--export-proof</code> and <code>--verify-proof</code>.</p>
    </td>
    <td width="50%" valign="top">
      <h3>10. 📦 Pi-Style Compaction &amp; 4-Tier Risk Gate</h3>
      <p><code>src/orchestrator/compaction.ts</code> · <code>src/security/riskGate.ts</code></p>
      <p>Compresses older message bus turns into a structured <code>PROGRESS</code> summary within a 6,000-token budget without ever splitting a <code>TASK_ASSIGN</code> / <code>RESULT</code> pair or <code>FILE_CONFLICT</code> alert, while enforcing Tier 0–3 blast-radius gating and regex secret redaction across all outputs.</p>
    </td>
  </tr>
</table>

<img src="./assets/divider.svg" alt="" width="100%" />

## 4. System Architecture Diagram

```mermaid
flowchart TB
    Owner["Human Owner (Termux 40-Col CLI / Mobile Web UI / A2A & MCP Clients)"]
    Coord["1. Main Coordinator Agent (DAG Planner · Symbol Repo-Map · Pi Context Compaction)"]

    subgraph Workers["Bounded 1-Level Worker Swarm (Max 3 Concurrent · Zero Sub-Spawning)"]
        R["2. Research Agent (READ-ONLY · Repo-Map & Symbol Analysis)"]
        C["3. Coding Agent (Scoped write_paths · SHA-256 File Claims)"]
        D["4. Debugging Agent (Closed-Loop Auto-Repair & Safety Rollback)"]
        T["5. Testing Agent (Node 24 --permission Micro-Sandbox)"]
        S["6. Security Audit Agent (READ-ONLY · Diff & Secret Scanner)"]
        Doc["7. Documentation Agent (Scoped *.md & docs/** Only)"]
    end

    subgraph SecurityAndTools["Deterministic Workspace Jail, Sandbox & Time-Travel Layer"]
        Jail["Workspace Jail (realpathSync) + SHA-256 Optimistic Locks + ACI Syntax Gate"]
        Sandbox["Zero-Docker Node Permission Sandbox (--permission --allow-fs-read=<ws>)"]
        Risk["4-Tier Blast-Radius Risk Gate + Child Process Env Secret Scrubbing"]
        Snap["Content-Addressed SHA-256 Snapshot Store & Tamper-Evident Execution Proofs"]
    end

    subgraph RoutingAndProtocols["Hybrid Complexity Router & Open Agent Protocols"]
        Router["Complexity Router (LOW / MEDIUM / HIGH) -> Gemini 3.5 Flash-Lite | Groq 70B | OpenRouter :free | GitHub | Local llama.cpp | Mock"]
        Protocols["Linux Foundation A2A v1.0.0 (/.well-known/agent-card.json) + MCP JSON-RPC 2.0 (/api/mcp & --mcp-stdio)"]
    end

    Owner -->|"Coding Goal / Tier 2 Approval [y/N]"| Coord
    Protocols -->|"JSON-RPC 2.0 Tasks & Tool Calls"| Coord
    Coord -->|"Topological DAG Dispatch"| R & C & D & T & S & Doc
    R & C & D & T & S & Doc --> Jail
    Jail --> Sandbox & Risk & Snap
    Coord & R & C & D & T & S & Doc --> Router
```

<img src="./assets/divider.svg" alt="" width="100%" />

## 5. Step-by-Step Execution & Auto-Repair Workflow

```mermaid
sequenceDiagram
    autonumber
    participant User as Owner / CLI
    participant Coord as Main Coordinator
    participant Code as Coding Agent
    participant Gate as ACI Syntax Gate & Blob Store
    participant Test as Testing Agent (Node Sandbox)
    participant Debug as Debugging Agent (Auto-Repair)
    participant Proof as Execution Proof Engine

    User->>Coord: Dispatch Goal (--goal "..." --workspace ./ws)
    Coord->>Coord: Build 1,000-Token Symbol Repo-Map & Compact Bus History
    Coord->>Code: Assign Scoped write_paths + Classify Complexity Tier
    Code->>Gate: Propose File Write / Surgical SEARCH-REPLACE Patch
    Gate->>Gate: Capture Pre-Step SHA-256 Snapshot + Validate Syntax (<10ms)
    Gate-->>Code: Commit File & Update SHA-256 Optimistic Lock
    Coord->>Test: Run Generated node:test in --permission Micro-Sandbox
    alt Test Failure Detected (failed > 0)
        Test->>Debug: Trigger Closed-Loop Auto-Repair (Max 2 Cycles)
        Debug->>Gate: Capture pre-repair Snapshot + Apply Surgical Fix
        Debug->>Test: Re-run Sandboxed node:test
        alt Repair Increases Failures
            Debug->>Gate: Automatic Safety Rollback to pre-repair Snapshot
        end
    end
    Coord->>Proof: Generate SHA-256 Hash-Chained Proof (.pocket-swarm/proof-<runId>.json)
    Proof-->>User: Final Report + Verifiable rootProofHash
```

<img src="./assets/divider.svg" alt="" width="100%" />

## 6. Technology Stack

<div align="center">

![TypeScript](https://img.shields.io/badge/TypeScript-5.8%20%2F%207.0-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22%20LTS%20%7C%2024%20LTS-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.21-000000?style=for-the-badge&logo=express&logoColor=white)
![React 19](https://img.shields.io/badge/React-19.0-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-8.3-646CFF?style=for-the-badge&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4.3-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)
![Android Termux](https://img.shields.io/badge/Android_Termux-ARM64-3DDC84?style=for-the-badge&logo=android&logoColor=black)

</div>

| Architectural Layer | Core Implementation | Key Engineering Rationale |
| :--- | :--- | :--- |
| **Orchestration & Compaction** | `src/orchestrator/dagEngine.ts`, `compaction.ts`, `autoRepair.ts` | Bounded 1-level 7-agent DAG, Pi-style 6,000-token compaction, closed-loop repair with auto-rollback |
| **Workspace & ACI Tooling** | `src/tools/workspaceTools.ts`, `repoMap.ts`, `patchEngine.ts`, `syntaxGate.ts`, `snapshotStore.ts` | Pure TS symbol extraction (zero native C++ bindings), `<10ms` syntax validation, content-addressed SHA-256 blobs |
| **Security, Sandbox & Proofs** | `src/security/riskGate.ts`, `nodeSandbox.ts`, `executionProof.ts` | 4-Tier blast-radius gate, Node `--permission` micro-sandbox, `node:crypto` hash-chained execution proofs |
| **Provider & Complexity Router** | `src/providers/providerRouter.ts`, `complexityRouter.ts` | Zero-SDK native `fetch` adapters (`Gemini`, `Groq`, `OpenRouter :free`, `GitHub`, `local_llama`, `Mock`) with 30s cooldown |
| **Open Protocols & Interfaces** | `src/protocols/a2aAndMcp.ts`, `cli.mjs`, `server.ts`, `src/App.tsx` | Linux Foundation A2A v1.0.0 Agent Card, MCP JSON-RPC 2.0 (HTTP + stdio), 40-col Termux CLI & mobile dashboard |

<img src="./assets/divider.svg" alt="" width="100%" />

## 7. Verified Performance & Testing

All metrics below are measured via `npm run bench` (`src/bench.ts`) and `npm test` (`src/tests/empire.test.ts`) on real mobile ARM64 hardware (**Samsung Galaxy A17 5G**, Android Termux `android/arm64`, Node `v24.17.0`, 8-core ARM64):

| Benchmark Metric | Verified Galaxy A17 5G (`android/arm64`, Node `v24.17.0`) | Target Engineering Budget | Status |
| :--- | :--- | :--- | :--- |
| **Process RSS Memory** | **`71.6 – 74.8 MB`** | `< 250 MB` (6 GB Phone Safe) | **PASS (`3.4x` under budget)** |
| **V8 Heap Used** | **`12.8 – 13.2 MB`** | `< 80 MB` | **PASS (`6.1x` under budget)** |
| **4-Tier Risk Gate Throughput** | **`6,499 – 13,625 evals/sec`** | `> 5,000 evals/sec` | **PASS** |
| **7-Agent Mock DAG Latency** | **`< 660 ms`** (Coordinator + 6 Workers) | `< 1,000 ms` | **PASS** |
| **Pre-Save ACI Syntax Gate** | **`< 10 ms` per file** (In-process `stripTypeScriptTypes` + `vm.Script`) | `< 25 ms` | **PASS** |
| **Automated Verification Suite** | **`20 / 20 tests passing`** (`node:test` + `tsx`) | `100% green` on Node 22 & 24 | **PASS (`100%`)** |

<details>
<summary><strong>🔬 Click to expand all 20 verified automated tests in <code>src/tests/empire.test.ts</code></strong></summary>

<br />

1. **Canonical 7-Agent Role Enforcement:** Verifies strictly 7 agents exist and Read-Only agents (`RESEARCH_AGENT`, `SECURITY_AUDIT_AGENT`) are Tier 3 hard-blocked from file writes or shell commands.
2. **Topological Task DAG & Crash Recovery:** Verifies `depends_on` ordering, max 2 retry cap, and atomic `./data/state.json` persistence.
3. **SHA-256 Optimistic Concurrency Control:** Verifies concurrent reader/writer SHA-256 lock mismatches block silent overwrites and emit `FILE_CONFLICT`.
4. **4-Tier Blast-Radius Risk Gate:** Verifies Tier 3 hard-blocks (`/`, `$HOME`, `~/.ssh`, `~/.termux`, `.env`, `../../etc/shadow`) and Tier 2 Owner Approval pause/resume (`git push`).
5. **Live Provider Request Shaping & 429/5xx Failover:** Verifies exact HTTP request shaping for Gemini, Groq, OpenRouter Free, and GitHub Models plus automatic cooldown failover.
6. **Secret Redaction & Path-Traversal Confinement:** Verifies regex scrubbing of `AIza...`, `gsk_...`, `ghp_...`, `sk-...` tokens and `resolveWorkspaceJail` blocking `../` escapes.
7. **Real `WorkspaceToolEngine` & Child Env Scrubbing:** Verifies real disk I/O in `os.tmpdir()`, SHA-256 locking, and removal of API keys from child `process.env`.
8. **Live Provider End-to-End Execution:** Verifies structured JSON code generation (`calculator.js` + `calculator.test.js`) and sandboxed test runner execution.
9. **Zero-Compile Symbol Repo-Map (`generateRepoMap`):** Verifies JS/TS, Python, and Rust symbol extraction with cross-file ranking and strict `maxTokens` cap.
10. **Surgical `SEARCH/REPLACE` Patch Engine (`patchFile`):** Verifies exact and whitespace-normalized edits, SHA-256 lock checks, and clean rejection of missing/ambiguous blocks.
11. **ACI Pre-Save Syntax Gate (`validateSyntaxBeforeSave`):** Verifies broken `.ts`, `.js`, and `.json` syntax is blocked before disk write, leaving original files untouched.
12. **Crash-Safe SHA-256 Snapshot Store (`snapshotStore`):** Verifies content-addressed blob capture, diffing, and time-travel restore without creating or touching `.git`.
13. **Closed-Loop Auto-Repair Debugger (Success Path):** Verifies catching a failing `node:test`, applying a surgical fix, and re-running tests to green.
14. **Closed-Loop Auto-Repair Automatic Safety Rollback:** Verifies automatic restore of the `pre-repair` snapshot when a bad patch increases test failures.
15. **Pi-Style Token-Budget Context Compaction (`compactMessageHistory`):** Verifies compressing older turns into a `PROGRESS` summary within `maxTokens` without splitting paired `TASK_ASSIGN`/`RESULT` messages.
16. **Zero-Docker Node Native Permission Micro-Sandbox (`runSandboxedNodeTest`):** Verifies valid in-workspace tests pass while out-of-workspace file reads fail with `ERR_ACCESS_DENIED`.
17. **Linux Foundation A2A v1.0.0 Agent Card (`buildA2AAgentCard`):** Verifies A2A v1.0.0 metadata, endpoints, capabilities, and all 7 canonical skills.
18. **Model Context Protocol (MCP) JSON-RPC 2.0 Bridge (`handleMcpJsonRpc`):** Verifies `initialize`, `tools/list`, and `tools/call` while blocking Tier 3 paths via the Risk Gate.
19. **Hybrid Complexity-Aware Router (`complexityRouter`):** Verifies `LOW`/`MEDIUM`/`HIGH` task classification, local SLM preference for `LOW` tasks, and automatic `HIGH` escalation when `retryCount >= 1`.
20. **Tamper-Evident Execution Proof Bundle (`executionProof`):** Verifies SHA-256 hash-chained receipt generation and proves 1-byte tampering on test counts, file hashes, or step logs returns `valid: false`.

</details>

<img src="./assets/divider.svg" alt="" width="100%" />

## 8. Live Demo & Screenshots Section

<div align="center">
  <picture>
    <img src="./assets/hero-banner.svg" alt="PocketSwarm Terminal & Mobile Web UI Preview" width="100%" />
  </picture>
  <p><em>💡 To display your own recorded Android Termux / Web UI screen capture here, drop a GIF or SVG at <code>./assets/demo.gif</code> and replace the image path above.</em></p>
</div>

### Verified Live CLI Execution Output (Android Termux `android/arm64` · Node `v24.17.0`)

```text
========================================
 PocketSwarm v3.1.0 — 7-Agent Swarm CLI
 Termux ARM64 & Desktop | ₹0 Free-Tier
========================================
Workspace: ./workspace/calculator
Provider:  auto
Goal:      Create a modular calculator.js and calculator.test.js with add, subtract, multiply, and divide

--- PocketSwarm DAG Complete ---
Final Status:    COMPLETED
Active Model:    gemini-3.5-flash-lite
Workspace Files: README.md, calculator.js, calculator.test.js
[COMPLETED] RESEARCH_AGENT: Inspected workspace symbols and planned ES Module exports
[COMPLETED] CODING_AGENT: Implemented calculator.js with add, subtract, multiply, divide
[COMPLETED] DEBUGGING_AGENT: Verified division-by-zero guard and ES Module export signatures
[COMPLETED] TESTING_AGENT: Created and executed calculator.test.js inside Node --permission sandbox
   -> Tests: 4 passed, 0 failed
[COMPLETED] SECURITY_AUDIT_AGENT: Audited workspace diffs; verified 0 leaked secrets and strict jail confinement
[COMPLETED] DOCUMENTATION_AGENT: Synchronized README.md with usage examples

Self-Diagnostics: 8/8 checks passed.
Exported Tamper-Evident Execution Proof Bundle:
  Proof Path:       ./workspace/calculator/.pocket-swarm/proof-latest.json
  Self-Verified:    VALID (SHA-256 chain intact · 6/6 steps · 3 files hashed)
```

<img src="./assets/divider.svg" alt="" width="100%" />

## 9. Interactive Roadmap

| Version / Milestone | Status | Core Engineering Deliverables |
| :--- | :---: | :--- |
| **`v1.0.0` — Core 7-Agent Swarm** | ✅ **Shipped** | Bounded 1-level 7-agent DAG, SHA-256 optimistic file locking, 4-Tier Blast-Radius Risk Gate, free-tier multi-provider failover, 40-col Termux CLI (`cli.mjs`) |
| **`v1.1.0` — Precision & ACI Gate** | ✅ **Shipped** | Zero-compile TS/Py/Rust symbol Repo-Map (`repoMap.ts`), surgical `SEARCH/REPLACE` patch engine (`patchEngine.ts`), `<10ms` Pre-Save ACI Syntax Gate (`syntaxGate.ts`) |
| **`v1.2.0` — Time-Travel & Auto-Repair** | ✅ **Shipped** | Crash-safe content-addressed SHA-256 blob snapshots (`--history`, `--diff`, `--undo` without touching `.git`), closed-loop auto-repair with automatic safety rollback |
| **`v2.0.0` — Pi Context Compaction** | ✅ **Shipped** | Pi-style 6,000-token message bus compaction (`compaction.ts`) preserving paired task/result context, lean zero-SDK dependency footprint |
| **`v3.0.0` – `v3.1.0` — Sandbox, A2A/MCP & Proofs** | ✅ **Shipped** | Zero-Docker Node 22/24 `--permission` micro-sandbox (`nodeSandbox.ts`), Linux Foundation A2A v1.0.0 + MCP JSON-RPC 2.0 bridge, Hybrid Complexity Router, SHA-256 Tamper-Evident Execution Proofs (`--export-proof`, `--verify-proof`) |
| **`v3.2.0` — Interactive Diff & Proof Inspector UI** | 🚧 **In Progress** | Mobile web dashboard visual diff viewer for `.pocket-swarm/snapshots` and interactive SHA-256 step-chain proof verifier |
| **`v4.0.0` — Edge NPU & Calibration Ledger** | 🗓️ **Planned** | On-device Android NPU / Vulkan `llama.cpp` preset profiles, multi-workspace GraphRAG-Lite symbol indexing, and Brier score confidence calibration ledger |

<img src="./assets/divider.svg" alt="" width="100%" />

## 10. Quick Start & Usage (Termux + Desktop)

### 1. Install & Run Verification Suite in 3 Commands

```bash
# On Android Termux: pkg install nodejs-lts git ripgrep -y
git clone https://github.com/praduman-supanekar/pocket-swarm.git && cd pocket-swarm
npm install --no-audit --no-fund
npm test && npm run bench
```

### 2. Configure `$0 / ₹0` Free-Tier API Keys (Optional — Works in Zero-Key Mock Mode Out of the Box)

```bash
cp .env.example .env
```

```dotenv
# Add any 1 or more free-tier keys (automatic failover order):
GEMINI_API_KEY=your_gemini_key_here          # Default: gemini-3.5-flash-lite
GROQ_API_KEY=your_groq_key_here              # Default: llama-3.3-70b-versatile
OPENROUTER_API_KEY=your_openrouter_key_here  # Default: meta-llama/llama-3.3-70b-instruct:free
GITHUB_TOKEN=your_github_token_here          # Default: gpt-4o-mini
LOCAL_LLM_URL=http://127.0.0.1:8080/v1       # Optional local llama.cpp server on Termux
```

### 3. Complete CLI Command Reference (`node cli.mjs`)

| CLI Command | Description |
| :--- | :--- |
| `node cli.mjs` | Launch interactive 40-column Android Termux menu (`1–7` actions) |
| `node cli.mjs --goal "<task>" --workspace <dir> --provider auto` | Decompose and execute a coding goal across all 7 agents in `<dir>` |
| `node cli.mjs --history --workspace <dir>` | List content-addressed SHA-256 snapshots in `<dir>/.pocket-swarm/snapshots` |
| `node cli.mjs --diff <stepId> --workspace <dir>` | Show added, modified, and deleted workspace files since `<stepId>` |
| `node cli.mjs --undo <stepId> --workspace <dir>` | Atomically restore workspace files to snapshot `<stepId>` |
| `node cli.mjs --export-proof --workspace <dir>` | Generate SHA-256 hash-chained execution receipt `<dir>/.pocket-swarm/proof-<runId>.json` |
| `node cli.mjs --verify-proof <path>` | Recompute step hashes & `rootProofHash` to detect even 1 byte of tampering |
| `node cli.mjs --mcp-stdio --workspace <dir>` | Run PocketSwarm as a stdio JSON-RPC 2.0 Model Context Protocol (MCP) tool server |
| `npm run dev` | Start Express + React mobile-first web dashboard on `http://localhost:3000` |
| `npm test && npm run bench` | Run all 20 automated `node:test` checks and real hardware RAM/latency benchmark |

### 4. Open Agent Protocol Endpoints (A2A v1.0.0 & MCP JSON-RPC 2.0)

```bash
# 1. Fetch Linux Foundation A2A v1.0.0 Agent Card
curl -s http://localhost:3000/.well-known/agent-card.json | jq .

# 2. Invoke MCP JSON-RPC 2.0 Tool (repo_map, read_file, patch_file, snapshot_diff, risk_check)
curl -s -X POST http://localhost:3000/api/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"repo_map","arguments":{"maxTokens":600}}}'

# 3. Fetch & Verify Latest Tamper-Evident Execution Proof Bundle
curl -s http://localhost:3000/api/proof/latest | jq .verification
```

<img src="./assets/divider.svg" alt="" width="100%" />

## 11. 4-Tier Security & Governance Matrix

Every file operation, tool call, and shell command proposed by any worker agent or external MCP client passes through `src/security/riskGate.ts` before execution:

| Risk Tier | Classification | Covered Operations | Deterministic Enforcement |
| :--- | :--- | :--- | :--- |
| **Tier 0** | **Safe (Read-Only)** | `read_file`, `list_files`, `search_repo`, `git_status`, `git_diff` inside workspace jail | **Auto-Allow** |
| **Tier 1** | **Low (Scoped Edit & Test)** | `write_file` / `patch_file` inside assigned `write_paths` with valid SHA-256 claim & `<10ms` Syntax Gate; sandboxed `node:test` | **Auto-Allow + Audit Log** |
| **Tier 2** | **Confirm (High Blast Radius)** | `git push`, `npm install`, deleting files, or writing outside assigned `write_paths` | **Pause Task for Owner Approval (`[y/N]`, default Deny)** |
| **Tier 3** | **Catastrophic (Forbidden)** | `rm -rf /`, `curl \| sh`, reading `.env`, path traversal (`../`), touching `$HOME`, `~/.ssh`, `~/.termux`, or Read-Only agent mutations | **Hard-Block Immediately + Security Alert** |

- **Zero API Key Leakage to Child Processes:** `createScrubbedChildEnv()` strips `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, and `GITHUB_TOKEN` before spawning any test or command.
- **Zero `.git` Corruption Guarantee:** Time-travel snapshots store blobs exclusively under `.pocket-swarm/snapshots/blobs/<sha256>` and never rename, lock, or mutate the user's `.git` folder.

<img src="./assets/divider.svg" alt="" width="100%" />

## 12. Contributing, Security Policy & License

- **Contributing Guide:** See [CONTRIBUTING.md](./CONTRIBUTING.md) for pull request standards, required `npm run lint` (`tsc --noEmit`) and `npm test` (`20/20` pass) verification, and vulnerability disclosure guidelines.
- **Release History:** See [CHANGELOG.md](./CHANGELOG.md) for detailed semantic version notes across `v1.0.0` through `v3.1.0`.
- **License:** Distributed under the [MIT License](./LICENSE) — Copyright © 2026 Praduman Supanekar.

<img src="./assets/divider.svg" alt="" width="100%" />

## 13. Long-Term Vision

Software engineering autonomy should not require a $3,000 desktop workstation, a 4 GB Docker daemon, or $100/month in proprietary API subscriptions.
**PocketSwarm** proves that a smartphone in your pocket running Android Termux can orchestrate a 7-agent coding swarm inside **72 MB of RAM** with hardware-grade Node permission sandboxing, surgical AST-aware patching, and cryptographic execution proofs.
Our long-term mission is to make verifiable, zero-Docker, local-first multi-agent engineering accessible to every developer, student, and builder on any ARM64 or x64 device worldwide.

<img src="./assets/divider.svg" alt="" width="100%" />

## 14. Footer

<div align="center">

**Built with precision for Android Termux (`android/arm64`) & Desktop · Released under the [MIT License](./LICENSE)**

<p>
  <a href="#readme-top">⬆️ Back to Top</a> •
  <a href="./CHANGELOG.md">Changelog</a> •
  <a href="./CONTRIBUTING.md">Contributing</a> •
  <a href="./LICENSE">MIT License</a>
</p>

</div>

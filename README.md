<div align="center">

# PocketSwarm v3.0.0

**Lightweight 7-Agent Coding Swarm for Android Termux & Desktop — ₹0 / $0 Cost**

[![CI Status](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml/badge.svg)](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml)
[![Version: 3.0.0](https://img.shields.io/badge/Version-3.0.0-brightgreen.svg)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org/)
[![Termux ARM64 Verified](https://img.shields.io/badge/Termux-ARM64%20Verified%20(81.9%20MB%20RSS)-00C853.svg)](#real-hardware-benchmarks-galaxy-a17-5g--desktop)
[![Protocols: A2A v1.0 + MCP](https://img.shields.io/badge/Protocols-A2A%20v1.0%20%2B%20MCP-purple.svg)](#open-agent-protocol-interoperability-a2a--mcp)
[![Cost: $0 / ₹0 Free-Tier First](https://img.shields.io/badge/Cost-%240%20%2F%20%E2%82%B90%20Free--Tier%20First-orange.svg)](#free-tier-api-setup-0--0)

</div>

---

**PocketSwarm v3.0.0** is a production-grade, one-level 7-agent coding orchestrator engineered to run locally on a **6 GB RAM Android phone (Termux ARM64)** or any desktop without Docker, heavy vector databases, or paid API lock-in. Verified on real mobile hardware (**Samsung Galaxy A17 5G**, `android/arm64`, Node `v24.17.0`) at just **`81.9 MB RSS`** and **`12.9 MB V8 Heap`**, it combines a **Zero-Docker Node Native Permission Micro-Sandbox (`--permission`)**, **Linux Foundation A2A v1.0.0 + MCP JSON-RPC 2.0 interoperability**, **SHA-256 optimistic file locking**, a **4-Tier Blast-Radius Risk Gate**, **time-travel blob snapshots**, **closed-loop auto-repair**, and **automatic free-tier LLM failover** (`Gemini -> Groq -> OpenRouter Free -> GitHub Models -> Local llama.cpp -> Mock`).

---

## Core v3.0.0 Engineering Breakthroughs

PocketSwarm v3.0 solves the biggest security, interoperability, routing, and verification challenges in multi-agent coding tools:

1. **Zero-Docker Node Native Permission Micro-Sandbox (`src/security/nodeSandbox.ts`)**
   *Real OS/runtime isolation on Android Termux without Docker or root.* Auto-detects Node 24+ (`--permission`) and Node 20–23 (`--experimental-permission`) to execute untrusted generated test scripts inside a deny-by-default Node permission sandbox (`--allow-fs-read=<workspaceDir>` only, zero `--allow-child-process` or `--allow-worker`, and scrubbed child `process.env`). Any attempt by generated test code to read `$HOME`, `~/.ssh`, `~/.termux`, or files outside the workspace fails immediately with `ERR_ACCESS_DENIED`.
2. **Linux Foundation A2A v1.0.0 Agent Card + Mini MCP Server Bridge (`src/protocols/a2aAndMcp.ts`)**
   *Zero-dependency open protocol interoperability.* Publishes a standards-compliant A2A v1.0.0 Agent Card at `GET /.well-known/agent-card.json` (plus `POST /api/a2a/tasks` for `tasks/send` and `tasks/get`) and an MCP JSON-RPC 2.0 tool server at `POST /api/mcp` and `node cli.mjs --mcp-stdio` exposing `repo_map`, `read_file`, `patch_file`, `snapshot_diff`, and `risk_check`.
3. **Hybrid Complexity-Aware Router (`src/providers/complexityRouter.ts`)**
   *Dynamic SLM-to-Frontier escalation.* Classifies each task into `LOW` (Documentation, simple single-file summary/edit), `MEDIUM` (standard single-file coding/testing), or `HIGH` (Coordinator DAG planning, Security Audit, multi-file debugging, or `retryCount >= 1` automatic escalation), routing `LOW` tasks to local SLMs (`local_llama`) / fast free tier (`gemini-3.5-flash-lite`) and escalating `HIGH` tasks to the strongest configured reasoning model.
4. **Tamper-Evident Execution Proof Bundle (`src/security/executionProof.ts`)**
   *Cryptographic SHA-256 hash-chained receipts (`--export-proof` / `--verify-proof`).* Using Node's built-in `node:crypto`, hashes all workspace files, builds a hash-chained step log (`stepHash = sha256(prevHash + canonicalJson(step))`), computes `rootProofHash`, and writes `<workspaceDir>/.pocket-swarm/proof-<runId>.json` atomically. Altering even 1 byte of the goal, file hash, or test pass/fail count after generation causes `verifyExecutionProof` to reject the bundle.
5. **Zero-Compile TS Symbol Repo-Map, Surgical `SEARCH/REPLACE` & `<10ms` Pre-Save Syntax Gate (`src/tools/repoMap.ts`, `src/tools/patchEngine.ts`, `src/tools/syntaxGate.ts`)**
   *Aider + SWE-agent ACI inspired.* Extracts JS/TS, Python, and Rust symbol signatures within a ~1,000-token budget, applies exact or whitespace-normalized `SEARCH/REPLACE` patches, and rejects broken syntax before touching disk.
6. **Crash-Safe SHA-256 Blob Snapshots, Closed-Loop Auto-Repair & Pi-Style Context Compaction (`src/tools/snapshotStore.ts`, `src/orchestrator/autoRepair.ts`, `src/orchestrator/compaction.ts`)**
   *Never touches `.git`.* Deduplicates file blobs under `.pocket-swarm/snapshots/blobs/<sha256>`, automatically rolls back bad debug repairs if test failures increase, and compacts older bus turns without splitting `TASK_ASSIGN` / `RESULT` pairs.

---

## Architecture (`1 Coordinator + 6 Specialized Workers`)

PocketSwarm enforces a strict **one-level Coordinator-to-Worker** topology. Workers never spawn sub-workers, preventing runaway token loops and memory spikes on mobile hardware.

```mermaid
flowchart TD
    Owner(["👤 Human Owner / A2A Client / MCP Host"])
    Coord["🧠 1. Main Coordinator Agent<br/>Task DAG · Repo-Map · Pi Context Compaction"]

    subgraph Workers["6 Specialized Worker Agents (Strictly 1-Level)"]
        R["🔍 2. Research Agent<br/>(READ-ONLY · Symbol Repo-Map)"]
        C["⚡ 3. Coding Agent<br/>(Scoped write_paths · Surgical Patch)"]
        D["🛠️ 4. Debugging Agent<br/>(Closed-Loop Auto-Repair + Rollback)"]
        T["🧪 5. Testing Agent<br/>(Zero-Docker Node --permission Sandbox)"]
        S["🛡️ 6. Security Audit Agent<br/>(READ-ONLY · Diff & Secret Scanner)"]
        Doc["📝 7. Documentation Agent<br/>(Scoped *.md & docs/** only)"]
    end

    subgraph Guardrails["Deterministic Safety, Sandbox & Time-Travel Engine"]
        Jail["🔒 Workspace Jail · SHA-256 Optimistic Locks · Pre-Save Syntax Gate"]
        Sandbox["🛡️ Node Native Permission Sandbox (--permission --allow-fs-read=<ws>)"]
        Snap["⏪ SHA-256 Blob Snapshot Store (--history / --diff / --undo)"]
        Gate["🚦 4-Tier Blast-Radius Risk Gate + Child Env Secret Scrubbing"]
    end

    subgraph Router["₹0 / $0 Free-Tier Provider Router"]
        Chain["Gemini (gemini-3.5-flash-lite) ➔ Groq (Llama 3.3 70B) ➔ OpenRouter (:free) ➔ GitHub Models ➔ Local llama.cpp ➔ Mock"]
    end

    Owner -->|"CLI / Web / A2A / MCP"| Coord
    Coord -->|"Topological DAG"| R & C & D & T & S & Doc
    R & C & D & T & S & Doc --> Jail
    Jail --> Sandbox & Snap & Gate
    R & C & D & T & S & Doc --> Chain
```

---

## Engineering Architecture Comparison

| Capability | **PocketSwarm (`v3.0.0`)** | Heavy Desktop / Docker Multi-Agent Tools |
| :--- | :--- | :--- |
| **Measured RAM Footprint** | **`81.9 MB RSS` / `12.9 MB V8 Heap` (Galaxy A17 5G)** | `1.5 GB – 4+ GB RAM` |
| **Test Execution Sandbox** | **Zero-Docker Node Native `--permission` Micro-Sandbox** | Requires heavy Docker daemon (unsupported on unrooted Android) |
| **Open Protocol Support** | **Built-in A2A v1.0.0 (`/.well-known/agent-card.json`) + MCP** | Proprietary internal schemas only |
| **Android Termux (`android/arm64`)** | **Verified Native (`Node v24.17.0` / `v22+`)** | Fails on mobile ARM64 / C++ `tree-sitter` gyp errors |
| **Code Editing & Pre-Save Validation** | **Surgical `SEARCH/REPLACE` + `<10ms` Syntax Gate** | Full-file rewrites that can save broken syntax |
| **Time-Travel Checkpoints** | **Content-Addressed SHA-256 Blobs (Never touches `.git`)** | Shadow-git trackers that can leave `index.lock` |
| **Broken Test Recovery** | **Closed-Loop Auto-Repair + Auto-Rollback if worse** | Manual re-prompting or unguarded overwrites |
| **Recurring Monthly API Cost** | **$0 / ₹0 (Free-Tier Auto-Failover + Zero-Key Mock)** | $20–$100+/mo paid API keys required |

---

## Open Agent Protocol Interoperability (A2A + MCP)

PocketSwarm v3.0 natively speaks both **Linux Foundation Agent2Agent (A2A v1.0.0)** and **Anthropic/Linux Foundation Model Context Protocol (MCP JSON-RPC 2.0)** with zero heavyweight SDK dependencies:

- **A2A Agent Discovery**: `GET /.well-known/agent-card.json` returns PocketSwarm's A2A v1.0.0 Agent Card advertising all 7 canonical roles and capabilities.
- **A2A JSON-RPC Task Dispatch**: `POST /api/a2a/tasks` supports `tasks/send` (`{ goal, provider, workspaceDir }`) and `tasks/get`.
- **MCP Tool Server (HTTP & Stdio)**: `POST /api/mcp` or `node cli.mjs --mcp-stdio --workspace ./workspace` exposes `initialize`, `tools/list`, and `tools/call` for `repo_map`, `read_file`, `patch_file`, `snapshot_diff`, and `risk_check`.

---

## Quick Start & CLI Examples (Termux & Desktop)

### 1. Install & Verify in 3 Commands

```bash
# On Android Termux: pkg install nodejs-lts git ripgrep -y
git clone https://github.com/praduman-supanekar/pocket-swarm.git && cd pocket-swarm
npm install --no-audit --no-fund
npm test && npm run bench
```

### 2. Run Interactive Termux Menu, Live Coding Goals, MCP Server & Time-Travel Commands

```bash
# Launch interactive 40-column Termux menu
node cli.mjs

# Dispatch a real workspace coding goal
node cli.mjs \
  --goal "Create a calculator.js and calculator.test.js with add and multiply" \
  --workspace ./workspace/calculator \
  --provider auto

# Run PocketSwarm as a stdio MCP JSON-RPC 2.0 tool server
node cli.mjs --mcp-stdio --workspace ./workspace/calculator

# Export and verify a SHA-256 hash-chained Tamper-Evident Execution Proof Bundle
node cli.mjs --export-proof --workspace ./workspace/calculator
node cli.mjs --verify-proof ./workspace/calculator/.pocket-swarm/proof-latest.json

# Inspect SHA-256 content-addressed snapshots for a workspace
node cli.mjs --history --workspace ./workspace/calculator

# Diff current workspace files against a previous snapshot stepId
node cli.mjs --diff step-0001-m4x9z --workspace ./workspace/calculator

# Time-travel restore workspace to an exact prior snapshot stepId
node cli.mjs --undo step-0001-m4x9z --workspace ./workspace/calculator

# Run real hardware memory, Risk Gate throughput & DAG latency benchmark
npm run bench
```

### 3. Launch the Mobile-First Web Dashboard (Optional)

```bash
npm run dev
# Opens http://localhost:3000 (responsive down to 360px phone screens)
```

---

## Free-Tier API Setup (`$0 / ₹0`)

Copy `.env.example` to `.env` and add any one (or more) official free-tier keys. If zero keys are configured, PocketSwarm automatically runs in deterministic **Mock / Dry-Run Mode** out of the box.

```bash
cp .env.example .env
```

```dotenv
# 1. Google Gemini Free Tier (Default model: gemini-3.5-flash-lite)
GEMINI_API_KEY=your_gemini_key_here

# 2. Groq Cloud Free Tier (Default model: llama-3.3-70b-versatile)
GROQ_API_KEY=your_groq_key_here

# 3. OpenRouter Free Models (:free endpoints)
OPENROUTER_API_KEY=your_openrouter_key_here

# 4. GitHub Models Free Tier (gpt-4o-mini)
GITHUB_TOKEN=your_github_token_here
```

---

## 4-Tier Blast-Radius Risk Gate

Every file access and shell command proposed by any worker agent or MCP client is evaluated by `src/security/riskGate.ts` before execution:

| Risk Tier | Classification | Examples | Enforcement Action |
| :--- | :--- | :--- | :--- |
| **Tier 0** | **Read-Only** | `read_file`, `list_files`, `search_repo`, `git_status`, `git_diff` inside workspace | **Auto-Allow** |
| **Tier 1** | **Scoped Local Edit / Test** | `write_file` / `patch_file` inside `write_paths` with valid SHA-256 lock & Syntax Gate; sandboxed `node --test` | **Auto-Allow + Audit Log** |
| **Tier 2** | **High Blast Radius** | `git push`, `npm install`, deleting files, writing outside assigned `write_paths` | **Pause Task for Owner Approval (`[y/N]`, default Deny)** |
| **Tier 3** | **Catastrophic / Forbidden** | `rm -rf /`, `curl \| sh`, reading `.env`, escaping workspace (`../`), touching `~/.ssh` or `~/.termux` | **Hard Block Immediately** |

---

## Real Hardware Benchmarks (Galaxy A17 5G & Desktop)

Run `npm run bench` (`src/bench.ts`) on your device to measure real runtime metrics with zero fabricated numbers.

Verified live on a **Samsung Galaxy A17 5G** (Android Termux `android/arm64`, Node `v24.17.0`):

| Metric | Verified Galaxy A17 5G (`android/arm64`) | Target / Budget |
| :--- | :--- | :--- |
| **Process RSS Memory** | **`81.9 MB`** | `< 250 MB` (6 GB Termux Safe) |
| **V8 Heap Used** | **`12.9 MB`** | `< 80 MB` |
| **4-Tier Risk Gate Throughput** | **`16,000+ evals/sec`** | `> 10,000 evals/sec` |
| **7-Agent Mock DAG Latency** | **`< 650 ms`** (6/6 worker tasks + Coordinator) | `< 1,000 ms` |
| **Automated Test Suite** | **`20/20 tests passing`** (`node:test`) | `100% pass` |
| **Runtime Platform** | **`android/arm64` · Node `v24.17.0`** | Zero Docker / Native Node `--permission` |

---

## Contributing & License

- Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CHANGELOG.md](./CHANGELOG.md).
- Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Praduman Supanekar.

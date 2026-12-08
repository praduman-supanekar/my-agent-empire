<div align="center">

# PocketSwarm v2.0.0

**Lightweight 7-Agent Coding Swarm for Android Termux & Desktop — ₹0 / $0 Cost**

[![CI Status](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml/badge.svg)](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml)
[![Version: 2.0.0](https://img.shields.io/badge/Version-2.0.0-brightgreen.svg)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org/)
[![Termux ARM64 Verified](https://img.shields.io/badge/Termux-ARM64%20Verified%20(81.9%20MB%20RSS)-00C853.svg)](#real-hardware-benchmarks-galaxy-a17-5g--desktop)
[![Cost: $0 / ₹0 Free-Tier First](https://img.shields.io/badge/Cost-%240%20%2F%20%E2%82%B90%20Free--Tier%20First-orange.svg)](#free-tier-api-setup-0--0)

</div>

---

**PocketSwarm** is a production-grade, one-level 7-agent coding orchestrator engineered to run locally on a **6 GB RAM Android phone (Termux ARM64)** or any desktop without Docker, heavy vector databases, or paid API lock-in. Verified on real mobile hardware (**Samsung Galaxy A17 5G**, `android/arm64`, Node `v24.17.0`) at just **`81.9 MB RSS`** and **`12.9 MB V8 Heap`**, it combines **SHA-256 optimistic file locking**, a **4-Tier Blast-Radius Risk Gate**, **time-travel blob snapshots**, **closed-loop auto-repair**, and **automatic free-tier LLM failover** (`Gemini -> Groq -> OpenRouter Free -> GitHub Models -> Local llama.cpp -> Mock`).

---

## 5 Core v2.0 Engineering Breakthroughs

PocketSwarm v2.0 solves the biggest reliability and resource bottlenecks in existing multi-agent coding tools:

1. **Zero-Compile TS Symbol Repo-Map + Surgical `SEARCH/REPLACE` (`src/tools/repoMap.ts`, `src/tools/patchEngine.ts`)**
   *Aider-inspired, zero native C++ `tree-sitter` builds.* Walks the workspace jail to extract JS/TS, Python, and Rust symbol signatures with line numbers, ranks files by cross-file reference frequency within a strict ~1,000-token budget, and applies exact or whitespace-normalized `SEARCH/REPLACE` patches while rejecting missing or ambiguous blocks cleanly.
2. **Pre-Save ACI Syntax Gate (`src/tools/syntaxGate.ts`)**
   *SWE-agent ACI-inspired.* Synchronously validates `.json` (`JSON.parse`) and `.js`/`.mjs`/`.cjs`/`.ts` syntax in `<10ms` before writing to disk. If an LLM proposes broken syntax, the write is rejected before touching disk so the original file remains 100% intact.
3. **Crash-Safe SHA-256 Content-Addressed Blobs (`src/tools/snapshotStore.ts`)**
   *Outperforms shadow-git trackers.* Never touches, renames, or locks the user's `.git` directory (avoiding `.git_disabled` / `index.lock` repo corruption) and works identically in non-Git folders. Deduplicates file blobs under `.pocket-swarm/snapshots/blobs/<sha256>` with atomic `steps.json` manifests for instant `--history`, `--diff`, and `--undo` time travel.
4. **Closed-Loop Auto-Repair + Automatic Safety Rollback (`src/orchestrator/autoRepair.ts`)**
   *Test fail -> Surgical fix -> Re-test -> Revert if worse.* When `TESTING_AGENT` detects failing `node --test` assertions, `DEBUGGING_AGENT` captures a `pre-repair` snapshot, applies a surgical patch guarded by `syntaxGate`, and re-runs `node --test`. If failures increase, PocketSwarm automatically rolls back to the pre-repair snapshot.
5. **Pi-Style Context Compaction + 4-Tier Blast-Radius Risk Gate + ₹0 Free-Tier Failover (`src/orchestrator/compaction.ts`, `src/security/riskGate.ts`, `src/providers/providerRouter.ts`)**
   *`earendil-works/pi`-inspired.* Compresses older bus turns into a structured `PROGRESS` summary (`Goal`, `Completed Tasks`, `Active Decisions`, `Files Touched`, `Blockers`) without ever splitting a `TASK_ASSIGN` / `RESULT` pair or `FILE_CONFLICT` alert from its context, keeping long sessions inside free-tier TPM limits.

---

## Architecture (`1 Coordinator + 6 Specialized Workers`)

PocketSwarm enforces a strict **one-level Coordinator-to-Worker** topology. Workers never spawn sub-workers, preventing runaway token loops and memory spikes on mobile hardware.

```mermaid
flowchart TD
    Owner(["👤 Human Owner (CLI / Mobile Web UI)"])
    Coord["🧠 1. Main Coordinator Agent<br/>Task DAG · Repo-Map · Pi Context Compaction"]

    subgraph Workers["6 Specialized Worker Agents (Strictly 1-Level)"]
        R["🔍 2. Research Agent<br/>(READ-ONLY · Symbol Repo-Map)"]
        C["⚡ 3. Coding Agent<br/>(Scoped write_paths · Surgical Patch)"]
        D["🛠️ 4. Debugging Agent<br/>(Closed-Loop Auto-Repair + Rollback)"]
        T["🧪 5. Testing Agent<br/>(Writes & Runs real node --test)"]
        S["🛡️ 6. Security Audit Agent<br/>(READ-ONLY · Diff & Secret Scanner)"]
        Doc["📝 7. Documentation Agent<br/>(Scoped *.md & docs/** only)"]
    end

    subgraph Guardrails["Deterministic Safety & Time-Travel Engine"]
        Jail["🔒 Workspace Jail · SHA-256 Optimistic Locks · Pre-Save Syntax Gate"]
        Snap["⏪ SHA-256 Blob Snapshot Store (--history / --diff / --undo)"]
        Gate["🚦 4-Tier Blast-Radius Risk Gate + Child Env Secret Scrubbing"]
    end

    subgraph Router["₹0 / $0 Free-Tier Provider Router"]
        Chain["Gemini (gemini-3.5-flash-lite) ➔ Groq (Llama 3.3 70B) ➔ OpenRouter (:free) ➔ GitHub Models ➔ Local llama.cpp ➔ Mock"]
    end

    Owner -->|"Coding Goal / Tier 2 [y/N]"| Coord
    Coord -->|"Topological DAG"| R & C & D & T & S & Doc
    R & C & D & T & S & Doc --> Jail
    Jail --> Snap & Gate
    R & C & D & T & S & Doc --> Chain
```

---

## Engineering Architecture Comparison

| Capability | **PocketSwarm (`v2.0.0`)** | Heavy Desktop / Docker Multi-Agent Tools |
| :--- | :--- | :--- |
| **Measured RAM Footprint** | **`81.9 MB RSS` / `12.9 MB V8 Heap` (Galaxy A17 5G)** | `1.5 GB – 4+ GB RAM` |
| **Docker / C++ Native Bindings?** | **Zero Docker · Zero C++ `tree-sitter` compile** | Requires Docker daemon & native C++ toolchains |
| **Android Termux (`android/arm64`)** | **Verified Native (`Node v24.17.0` / `v22+`)** | Fails on mobile ARM64 / no Docker support |
| **Code Editing & Pre-Save Validation** | **Surgical `SEARCH/REPLACE` + `<10ms` Syntax Gate** | Full-file rewrites that can save broken syntax |
| **Time-Travel Checkpoints** | **Content-Addressed SHA-256 Blobs (Never touches `.git`)** | Shadow-git trackers that can leave `index.lock` |
| **Broken Test Recovery** | **Closed-Loop Auto-Repair + Auto-Rollback if worse** | Manual re-prompting or unguarded overwrites |
| **Recurring Monthly API Cost** | **$0 / ₹0 (Free-Tier Auto-Failover + Zero-Key Mock)** | $20–$100+/mo paid API keys required |

---

## Quick Start & CLI Examples (Termux & Desktop)

### 1. Install & Verify in 3 Commands

```bash
# On Android Termux: pkg install nodejs-lts git ripgrep -y
git clone https://github.com/praduman-supanekar/pocket-swarm.git && cd pocket-swarm
npm install --no-audit --no-fund
npm test && npm run bench
```

### 2. Run Interactive Termux Menu, Live Coding Goals & Time-Travel Commands

```bash
# Launch interactive 40-column Termux menu
node cli.mjs

# Dispatch a real workspace coding goal
node cli.mjs \
  --goal "Create a calculator.js and calculator.test.js with add and multiply" \
  --workspace ./workspace/calculator \
  --provider auto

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

Every file access and shell command proposed by any worker agent is evaluated by `src/security/riskGate.ts` before execution:

| Risk Tier | Classification | Examples | Enforcement Action |
| :--- | :--- | :--- | :--- |
| **Tier 0** | **Read-Only** | `read_file`, `list_files`, `search_repo`, `git_status`, `git_diff` inside workspace | **Auto-Allow** |
| **Tier 1** | **Scoped Local Edit / Test** | `write_file` / `patch_file` inside `write_paths` with valid SHA-256 lock & Syntax Gate; `node --test` | **Auto-Allow + Audit Log** |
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
| **Automated Test Suite** | **`15/15 tests passing`** (`node:test`) | `100% pass` |
| **Runtime Platform** | **`android/arm64` · Node `v24.17.0`** | Zero Docker / Native Node |

---

## Contributing & License

- Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CHANGELOG.md](./CHANGELOG.md).
- Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Praduman Supanekar.

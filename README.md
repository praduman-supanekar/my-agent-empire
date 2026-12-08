<div align="center">

# PocketSwarm

**Lightweight 7-Agent Coding Swarm for Android Termux & Desktop — ₹0 / $0 Cost**

[![CI Status](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml/badge.svg)](https://github.com/praduman-supanekar/pocket-swarm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org/)
[![Termux ARM64 Ready](https://img.shields.io/badge/Termux-ARM64%20Ready-00C853.svg)](#quick-start-termux--desktop)
[![Cost: $0 / ₹0 Free-Tier First](https://img.shields.io/badge/Cost-%240%20%2F%20%E2%82%B90%20Free--Tier%20First-orange.svg)](#free-tier-api-setup-0--0)

</div>

---

**PocketSwarm** is a production-grade, one-level 7-agent coding orchestrator engineered to run locally on a **6 GB RAM Android phone (Termux ARM64)** or any desktop without Docker, heavy vector databases, or paid API lock-in. It combines **SHA-256 optimistic file locking**, a **4-Tier Blast-Radius Risk Gate**, and **automatic free-tier LLM failover** (`Gemini -> Groq -> OpenRouter Free -> GitHub Models -> Local llama.cpp -> Mock`) so concurrent coding agents never overwrite each other's files or run unsafe shell commands.

---

## Architecture (`1 Coordinator + 6 Specialized Workers`)

PocketSwarm enforces a strict **one-level Coordinator-to-Worker** topology. Workers never spawn sub-workers, preventing runaway token loops and memory spikes on mobile hardware.

```mermaid
flowchart TD
    Owner(["👤 Human Owner (CLI / Mobile Web UI)"])
    Coord["🧠 1. Main Coordinator Agent<br/>Task DAG Decomposition · Max 3 Parallel Workers · Final Synthesis"]

    subgraph Workers["6 Specialized Worker Agents (Strictly 1-Level)"]
        R["🔍 2. Research Agent<br/>(READ-ONLY · 0 Writes · 0 Shell)"]
        C["⚡ 3. Coding Agent<br/>(Scoped write_paths · SHA-256 Lock)"]
        D["🛠️ 4. Debugging Agent<br/>(Edge-Case Guards · Minimal Patch)"]
        T["🧪 5. Testing Agent<br/>(Writes & Runs real node --test)"]
        S["🛡️ 6. Security Audit Agent<br/>(READ-ONLY · Diff & Secret Scanner)"]
        Doc["📝 7. Documentation Agent<br/>(Scoped *.md & docs/** only)"]
    end

    subgraph Guardrails["Deterministic Safety & Workspace Engine"]
        Jail["🔒 Canonical Workspace Jail & SHA-256 Optimistic File Claims"]
        Gate["🚦 4-Tier Blast-Radius Risk Gate + Child Env Secret Scrubbing"]
    end

    subgraph Router["₹0 / $0 Free-Tier Provider Router"]
        Chain["Gemini (gemini-3.5-flash-lite) ➔ Groq (Llama 3.3 70B) ➔ OpenRouter (:free) ➔ GitHub Models ➔ Local llama.cpp ➔ Mock"]
    end

    Owner -->|"Coding Goal / Tier 2 [y/N]"| Coord
    Coord -->|"Topological DAG"| R & C & D & T & S & Doc
    R & C & D & T & S & Doc --> Jail
    Jail --> Gate
    R & C & D & T & S & Doc --> Chain
```

---

## Why PocketSwarm?

| Feature | **PocketSwarm (`v1.0.0`)** | Heavy Desktop / Docker Multi-Agent Frameworks |
| :--- | :--- | :--- |
| **V8 Heap / RAM Footprint** | **`~10 MB Heap` (`< 200 MB RSS`)** | `1.5 GB – 4+ GB RAM` |
| **Docker / Container Required?** | **No (100% Native Node.js)** | Yes (Docker daemon / Linux VM required) |
| **Android Termux (ARM64) Support** | **First-Class (40-col CLI + Mobile Web UI)** | Fails on mobile ARM64 / no Docker support |
| **Concurrent File Overwrite Protection** | **SHA-256 Optimistic File Locking (`file_claims`)** | Last-writer-wins silent overwrites |
| **Shell & Filesystem Blast-Radius Gate** | **4-Tier Risk Gate + Scrubbed Child Env** | Unrestricted shell execution or all-or-nothing prompts |
| **Recurring Monthly API Cost** | **$0 / ₹0 (Free-Tier Auto-Failover + Zero-Key Mock)** | $20–$100+/mo paid API keys required |

---

## Quick Start (Termux & Desktop)

### 1. Install & Verify in 3 Commands

```bash
# On Android Termux: pkg install nodejs-lts git ripgrep -y
git clone https://github.com/praduman-supanekar/pocket-swarm.git && cd pocket-swarm
npm install --no-audit --no-fund
npm test && npm run bench
```

### 2. Run Interactive 40-Column Termux CLI or Flag Mode

```bash
# Launch interactive 40-column Termux menu (no arguments)
node cli.mjs

# Or dispatch a real workspace coding goal directly from the CLI
node cli.mjs \
  --goal "Create a calculator.js and calculator.test.js with add and multiply" \
  --workspace ./workspace/calculator \
  --provider auto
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

When an active provider returns HTTP `429` (rate limit) or `5xx`, the **Provider Router** places that provider into a 60-second cooldown and fails over to the next configured free-tier provider automatically.

---

## 4-Tier Blast-Radius Risk Gate

Every file access and shell command proposed by any worker agent is evaluated by `src/security/riskGate.ts` before execution:

| Risk Tier | Classification | Examples | Enforcement Action |
| :--- | :--- | :--- | :--- |
| **Tier 0** | **Read-Only** | `read_file`, `list_files`, `search_repo`, `git_status`, `git_diff` inside workspace | **Auto-Allow** |
| **Tier 1** | **Scoped Local Edit / Test** | `write_file` inside assigned `write_paths` with valid SHA-256 lock; `node --test` with scrubbed env | **Auto-Allow + Audit Log** |
| **Tier 2** | **High Blast Radius** | `git push`, `npm install`, deleting files, writing outside assigned `write_paths` | **Pause Task for Owner Approval (`[y/N]`, default Deny)** |
| **Tier 3** | **Catastrophic / Forbidden** | `rm -rf /`, `curl \| sh`, reading `.env`, escaping workspace (`../`), touching `~/.ssh` or `~/.termux` | **Hard Block Immediately** |

---

## Real Runtime Benchmark (`npm run bench`)

PocketSwarm ships with a zero-fabrication benchmark script (`src/bench.ts`) that measures your machine's real RSS memory, V8 heap usage, 4-Tier Risk Gate evaluation throughput, and full 7-agent DAG orchestration latency:

```bash
npm run bench
```

Example live output from `npm run bench`:

| Metric | Measured Value | Target / Budget |
| :--- | :--- | :--- |
| **Process RSS Memory** | `~178 MB` | `< 250 MB` (6 GB Termux Safe) |
| **V8 Heap Used** | `~10 MB` | `< 80 MB` |
| **4-Tier Risk Gate Throughput** | `~23,000+ evals/sec` (`~43 ms` / 1,000 cmds) | `> 10,000 evals/sec` |
| **7-Agent Mock DAG Latency** | `~540 ms` (6/6 worker tasks + Coordinator) | `< 1,000 ms` |
| **Runtime Platform** | Native Node.js `v22+` (`ARM64` / `x64`) | Zero Docker / Native Node |

---

## Contributing & License

- Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CHANGELOG.md](./CHANGELOG.md).
- Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Praduman Supanekar.

# MY AGENT EMPIRE

A lightweight, mobile-first 7-agent coding orchestration system built with React (TypeScript) and Node.js (Express/TypeScript). Designed to run seamlessly inside Google AI Studio Build preview and on low-RAM Android Termux (ARM64, 6 GB RAM, Node.js LTS) with zero recurring costs.

---

## 1. Canonical 7-Agent Architecture

`MY AGENT EMPIRE` enforces a strict one-level **Coordinator-to-Worker** topology. Only the Main Coordinator spawns worker tasks; workers never spawn sub-workers.

1. **Main Coordinator Agent (`MAIN_COORDINATOR`)**: Decomposes user coding goals into a Task DAG (`depends_on`, `read_paths`, `write_paths`), dispatches up to 3 independent workers in parallel, monitors SHA-256 file claims, resolves conflicts, and synthesizes the final execution report.
2. **Research Agent (`RESEARCH_AGENT` — READ-ONLY)**: Analyzes repository structure, symbols, and dependencies. Strictly zero file writes and zero shell execution.
3. **Coding Agent (`CODING_AGENT`)**: Implements features and patches strictly inside assigned `write_paths` after acquiring an optimistic SHA-256 file claim.
4. **Debugging Agent (`DEBUGGING_AGENT`)**: Diagnoses errors and stack traces, applying minimal verified fixes within assigned files.
5. **Testing Agent (`TESTING_AGENT`)**: Writes and runs tests strictly in test paths (`*.test.ts`, `src/tests/**`) and reports exact raw pass/fail results without fabrication.
6. **Security Audit Agent (`SECURITY_AUDIT_AGENT` — READ-ONLY)**: Scans code and diffs for leaked secrets, path traversal, command injection, and permission violations.
7. **Documentation Agent (`DOCUMENTATION_AGENT`)**: Updates Markdown and documentation files (`*.md`, `docs/**`) only.

### Coordination & Crash Recovery
- **Crash-Resumable State**: Persisted atomically to `./data/state.json` after every state transition.
- **SHA-256 Optimistic File Locking**: Tracks `file_claims` with before/after SHA-256 hashes. If Agent A attempts to overwrite a file actively read by Agent B at an older hash, a `FILE_CONFLICT` bus message is emitted and silent overwrites are blocked.
- **Compact Message Bus**: Enforces `tldr <= 200` characters and `body <= 3500` characters across `TASK_ASSIGN`, `PROGRESS`, `RESULT`, `BLOCKER`, `FILE_CONFLICT`, and `STOP` events.

---

## 2. ₹0 Free-Tier AI Provider Setup

The modular AI Provider Router (`src/providers/providerRouter.ts`) supports zero-cost execution out of the box via a deterministic Mock/Dry-Run mode and official free-tier APIs configured via environment variables (see `.env.example`):

| Provider | Environment Variable | Default Model | Notes |
| :--- | :--- | :--- | :--- |
| **Mock / Dry-Run** | *(None required)* | `empire-deterministic-mock-v1` | Zero-key offline/test execution |
| **Google Gemini** | `GEMINI_API_KEY` | `gemini-3.1-flash-lite` | Server-side `@google/genai` SDK |
| **Groq Cloud** | `GROQ_API_KEY` | `llama-3.3-70b-versatile` | OpenAI-compatible free tier |
| **OpenRouter** | `OPENROUTER_API_KEY` | `meta-llama/llama-3.2-3b-instruct:free` | `:free` model routing |
| **GitHub Models** | `GITHUB_TOKEN` | `gpt-4o-mini` | Azure AI inference endpoint |
| **Local llama.cpp** | `LOCAL_LLM_URL` | `local-gguf-q4_k_m` | Local Termux `http://127.0.0.1:8080/v1` |

- **Automatic Cooldown & Failover**: Any HTTP `429`, `5xx`, or timeout places the failing provider in a 30-second cooldown and automatically fails over to the next configured provider in the chain.

---

## 3. Deterministic 4-Tier Security Risk Gate

Every proposed agent action passes through `evaluateRiskGate()` (`src/security/riskGate.ts`):

- **Tier 0 (Safe — Auto-Allow + Audit Log)**: Read-only file inspection inside the workspace jail and standard `node --test` execution.
- **Tier 1 (Low — Auto-Allow + Audit Log)**: Reversible edits strictly inside the worker's assigned `write_paths`.
- **Tier 2 (Confirm — Owner Approval Required)**: File deletions, edits outside assigned scope, package installs, `git push`, `git reset --hard`, external deployments, or ambiguous shell commands (`sh -c`, `eval`). Pauses execution and presents an explicit Owner Approval card (`Approve` / `Deny`, default **Deny**).
- **Tier 3 (Catastrophic — Hard Block)**: Unconditionally rejects any access to `/`, `$HOME`, `~/.ssh`, `~/.termux`, `~/.bashrc`, `~/storage`, `.env`, secret files, or `../` symlink/path-traversal escapes outside the workspace root.
- **Automatic Secret Redaction**: Masks API keys (`AIza...`, `sk-...`, `gsk_...`, `ghp_...`), Bearer tokens, and JWTs as `[REDACTED_SECRET]` across all logs and UI outputs.

---

## 4. Android Termux Quick-Start (ARM64)

Run `MY AGENT EMPIRE` directly on Android Termux without Docker or heavy databases:

```bash
# 1. Install Node.js LTS, Git, and Ripgrep in Termux
pkg update && pkg install -y nodejs-lts git ripgrep

# 2. Clone the repository and enter the workspace
git clone <YOUR_REPO_URL> my-agent-empire
cd my-agent-empire

# 3. Install dependencies
npm install

# 4. Run the automated unit & security test suite
npm test

# 5. Run the 7-agent orchestrator headlessly via the Termux CLI
node cli.mjs --goal "Implement and verify token-bucket rate limiter middleware"

# 6. Check persisted ./data/state.json status or trigger Emergency Stop
node cli.mjs --status
node cli.mjs --stop

# 7. (Optional) Start the full-stack mobile web dashboard on port 3000
npm run dev
```

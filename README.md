# MY AGENT EMPIRE

A lightweight, mobile-first 7-agent coding orchestration system built with React (TypeScript) and Node.js (Express/TypeScript). Designed to run seamlessly inside Google AI Studio Build preview and on low-RAM Android Termux (ARM64, 6 GB RAM, Node.js LTS) in **Real Workspace Coding Mode** with a ₹0 recurring cost target.

---

## 1. Canonical 7-Agent Architecture

`MY AGENT EMPIRE` enforces a strict one-level **Coordinator-to-Worker** topology. Only the Main Coordinator spawns worker tasks; workers never spawn sub-workers.

1. **Main Coordinator Agent (`MAIN_COORDINATOR`)**: Inspects the target `workspaceDir` (`list_files` + `read_file`), breaks coding goals into a Task DAG (`depends_on`, `read_paths`, `write_paths`), dispatches up to 3 independent workers in parallel, monitors SHA-256 file claims, resolves conflicts, and writes the final verification report.
2. **Research Agent (`RESEARCH_AGENT` — READ-ONLY)**: Analyzes repository structure, symbols, and dependencies via `list_files`, `search_repo`, and `read_file`. Strictly zero file writes and zero shell execution.
3. **Coding Agent (`CODING_AGENT`)**: Implements features and patches strictly inside assigned `write_paths` using `write_file` after acquiring an optimistic SHA-256 file claim.
4. **Debugging Agent (`DEBUGGING_AGENT`)**: Diagnoses errors and stack traces, applying minimal verified fixes within assigned files.
5. **Testing Agent (`TESTING_AGENT`)**: Writes and runs tests strictly in test paths (`*.test.ts`, `src/tests/**`) via `run_command` with scrubbed child environment variables and reports exact raw pass/fail results.
6. **Security Audit Agent (`SECURITY_AUDIT_AGENT` — READ-ONLY)**: Scans code and `git_diff` output for leaked secrets, path traversal, command injection, and permission violations.
7. **Documentation Agent (`DOCUMENTATION_AGENT`)**: Updates Markdown and documentation files (`*.md`, `docs/**`) only.

---

## 2. Real Workspace Tool Engine (`src/tools/workspaceTools.ts`)

- **Canonical Workspace Jail**: Confines all operations to the configured `workspaceDir` (default `./workspace` or `--workspace <dir>` in CLI) using `fs.realpathSync` and `path.resolve`. Blocks `../` traversal, symlink escapes, and protected paths (`/`, `$HOME`, `~/.ssh`, `~/.termux`, `~/.bashrc`, `~/storage`, `.env`).
- **Real File & Repo Tools**:
  - `list_files(relDir)` & `search_repo(query)` (uses `rg` ripgrep if available, with pure Node recursive fallback)
  - `read_file(relPath)` (capped at 32 KB with 1-indexed line numbers)
  - `write_file(relPath, content, expectedBaseSha256?)` (enforces worker `write_paths`, SHA-256 optimistic lock, and `file_claims`)
  - `run_command(cmd, cwd)` (gated by `riskGate.ts`, 60s timeout, 32 KB output cap, and **scrubbed child `env`** stripping `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GITHUB_TOKEN`)
  - `git_status()`, `git_diff()`, and local `git_checkpoint(message)` (`git push` remains Tier 2 Owner Approval).

---

## 3. ₹0 Free-Tier Live AI Provider Router

The modular AI Provider Router (`src/providers/providerRouter.ts`) uses native `fetch` (zero extra dependencies) to call live free-tier APIs when keys exist in `.env`, with automatic 30s cooldown and failover on HTTP `429`/`5xx`/timeouts:

| Provider | Environment Variable | Default Model | Endpoint |
| :--- | :--- | :--- | :--- |
| **Google Gemini** | `GEMINI_API_KEY` | `gemini-2.5-flash` | `generativelanguage.googleapis.com/v1beta` |
| **Groq Cloud** | `GROQ_API_KEY` | `llama-3.3-70b-versatile` | `api.groq.com/openai/v1/chat/completions` |
| **OpenRouter Free** | `OPENROUTER_API_KEY` | `meta-llama/llama-3.3-70b-instruct:free` | `openrouter.ai/api/v1/chat/completions` |
| **GitHub Models** | `GITHUB_TOKEN` | `gpt-4o-mini` | `models.inference.ai.azure.com/chat/completions` |
| **Mock / Dry-Run** | *(Zero-Key Fallback)* | `empire-deterministic-mock-v1` | Built-in deterministic fallback |

---

## 4. Android Termux Quick-Start (ARM64)

```bash
# 1. Install Node.js LTS, Git, and Ripgrep in Termux
pkg update && pkg install -y nodejs-lts git ripgrep

# 2. Clone the repository and enter the workspace
git clone <YOUR_REPO_URL> my-agent-empire
cd my-agent-empire

# 3. Install dependencies
npm install

# 4. Run the automated unit & security test suite (7 test suites)
npm test

# 5. Run the 7-agent orchestrator on a target workspace with live or auto provider failover
node cli.mjs --goal "Implement token-bucket rate limiter" --workspace ./workspace --provider auto

# 6. Test interactive Termux [y/N] Owner Approval prompt on Tier 2 actions
node cli.mjs --goal "Update release docs and push" --workspace ./workspace --provider mock --tier2-demo
```

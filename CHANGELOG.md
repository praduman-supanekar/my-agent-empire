# Changelog

All notable changes to **PocketSwarm** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

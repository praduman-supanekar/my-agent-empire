# Contributing to PocketSwarm

Thank you for your interest in contributing to **PocketSwarm**! PocketSwarm is built to keep multi-agent coding orchestration lightweight, deterministic, and responsive on Android Termux (ARM64, 6 GB RAM) as well as desktop environments.

## Core Design Principles

1. **Strictly 7 Canonical Agents**: Maintain the one-level Coordinator-to-Worker architecture (`MAIN_COORDINATOR` + 6 specialized workers). Workers never spawn sub-workers.
2. **Low-RAM & Termux Friendly**: Do not introduce Docker requirements, native C++ binaries that fail to compile on Android ARM64, or bloated dependencies.
3. **Deterministic Safety Guardrails**: All file reads/writes must pass through the canonical Workspace Jail and SHA-256 optimistic file locking. All commands must pass through the 4-Tier Blast-Radius Risk Gate (`src/security/riskGate.ts`).
4. **₹0 / $0 Free-Tier First**: Never hardcode API keys or require paid subscriptions. Keep zero-key Mock mode working out of the box.

## Local Development & Verification

Before opening a Pull Request, ensure all checks pass locally:

```bash
# 1. Install dependencies
npm install

# 2. Run TypeScript typechecking (zero errors required)
npm run lint

# 3. Run the 8-test security, locking & live-provider test suite
npm test

# 4. Run the real runtime resource & latency benchmark
npm run bench
```

## Pull Request Checklist

- [ ] `tsc --noEmit` (`npm run lint`) passes with 0 errors.
- [ ] `npm test` passes 100% of unit and integration tests.
- [ ] New security rules or provider adapters include deterministic unit tests in `src/tests/empire.test.ts`.
- [ ] UI changes remain clean and responsive on 360px–420px mobile viewports.

## Reporting Security Issues

If you discover a path-traversal bypass, command-injection vector, or secret-redaction gap in `src/security/riskGate.ts` or `src/tools/workspaceTools.ts`, please open a security advisory or issue describing the reproduction steps without exposing real credentials.

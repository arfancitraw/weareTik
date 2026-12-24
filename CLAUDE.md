# CLAUDE.md — weareTik Governance & Agent Rules

## 1. Authority & Reference Order
When planning, editing, or reviewing code in `weareTik`, follow this precedence:
1. `CLAUDE.md` (repository standards, security boundaries, agent workflow)
2. `docs/challenge-specification.md` (feature parity, canonical `LiveEvent` schema, WebSocket & action contracts)
3. `docs/DECISIONS.md` (accepted architectural decisions and deviations)
4. `issues/issue-0X-*.md` (scope, file ownership, step-by-step plan, acceptance criteria)
5. `AI_NOTES.md` (operational summaries, handoffs, and per-issue execution notes)

## 2. Role Responsibilities (Antigravity Workflow)
- **Orchestrator:** Owns issue sequencing, dependency gates, and file ownership; prevents concurrent edits to shared entrypoints (`src/index.ts`).
- **Neon (Planning):** Breaks down requirements, edge cases, and test matrices; proposes `DECISIONS.md` entries before risky changes.
- **Hydrogen (Execution):** Implements scoped files only, runs verification commands, updates `AI_NOTES.md` and `DECISIONS.md` on every issue update, and reports concise diffs.

## 3. Core Engineering Constraints
- **Runtime:** Node.js (LTS) with strict TypeScript (`"strict": true`).
- **Cost Posture:** Zero paid SaaS APIs by default (`$0 / Rp0`); prefer local SQLite, bundled assets, OS/local TTS, and offline JSONL replay.
- **Network Boundary:** Bind HTTP and WebSocket servers strictly to `127.0.0.1` unless explicitly overridden.
- **Adapter Isolation:** Keep `EventSource` adapters (`replay`, `mock`, `tiktok-live`) decoupled from `rule-engine.ts`, `action-queue.ts`, and `ws-hub.ts`.
- **Test Hygiene:** Reset SQLite tables or use an isolated temporary database path before each test case.

## 4. Mandatory Issue Update Protocol
Whenever an issue is drafted, started, modified, or completed:
1. Append/update the issue section in `AI_NOTES.md` with date, actor, summary, and verification status.
2. Append a numbered decision record (`DEC-###`) in `docs/DECISIONS.md` whenever a library, schema, fallback, or protocol constraint changes.
3. Record the referenced `DEC-###` IDs in the issue's **Decision Updates** block.
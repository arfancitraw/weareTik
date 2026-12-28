# Issue #16 — End-to-End Parity Verification & `v1.0.0-local` Release Readiness

- **Status:** In Progress
- **Related Decisions:** `DEC-001`..`DEC-028`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Add `tests/daemon-e2e.test.ts` exercising the complete wired daemon (`createDaemon`) with `RuleEngine`, `ActionQueue`, `WsHub`, `TikFinityCompatWsServer` (`ws://127.0.0.1:<port>/`), `SqliteStore` points/sessions, `/dashboard`, and `/api/assets`.
2. Update `scripts/verify-local.ts` to audit all 6 overlays and `public/dashboard/*` for HTTP 200 and zero external URLs.
3. Bump `package.json` to `1.0.0`, update `README.md`, `RELEASE_NOTES.md`, `AI_NOTES.md`, and `docs/DECISIONS.md` (`DEC-028`).
4. Run all verification gates (`typecheck`, `build`, `npm test`, `scripts/verify-local.ts`) before tagging `v1.0.0-local`.

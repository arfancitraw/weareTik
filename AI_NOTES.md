# AI_NOTES.md — Operational Notes & Issue Summaries (`weareTik`)

## How Summaries Are Maintained
- **Neon** writes scope assumptions and edge cases before coding.
- **Orchestrator** tracks dependencies and file ownership.
- **Hydrogen** appends concise execution notes, commands run, and `DEC-###` links after every issue edit.

## Issue Tracking Log
| Issue | Status | Latest Decisions | Summary & Verification Notes                                                                          |
| :---- | :----- | :--------------- | :---------------------------------------------------------------------------------------------------- |
| #01   | Verified | DEC-001..004, DEC-012 | Local core daemon scaffolded on `feature/scaffolding`: `127.0.0.1` HTTP/WS, `node:sqlite` init, `EventSource`, `ReplayAdapter`, stub `TikTokLiveAdapter`, zero-CDN overlays. |
| #02   | Verified | DEC-005, DEC-006 | Deterministic `RuleEngine`, bounded `eventId` dedupe, `DEC-005` gift streak/threshold, SQLite/in-memory cooldown helpers, priority FIFO `ActionQueue`, 13/13 isolated unit tests passing. |
| #03   | Verified | DEC-007, DEC-008, DEC-013 | Local audio/TTS/overlay actions, `WsHub` keyed snapshot replay on connect, 4 zero-CDN XSS-safe overlays (`alerts`, `goals`, `counters`, `widgets`). |
| #04   | Draft  | DEC-009          | Flagged integrations: webhooks, keystroke simulation, OBS WebSocket, chatbot, song queue.             |
| #05   | Draft  | DEC-010          | Live TikTok connector adapter, reconnect/backoff, gift caching, session metrics.                      |
| #06   | Draft  | DEC-011          | Full test matrix, replay soak verification, security & local-bind audit.                              |

## Detailed Per-Issue Notes
- **#01 (Verified — 2026-12-24, Hydrogen):** Implemented all scoped files on `feature/scaffolding`. Chose Node.js v22 built-in `node:sqlite` (`DatabaseSync`) with ESM `NodeNext` (`DEC-012`) to avoid native build tooling on Windows. Verified `npm.cmd run typecheck` (exit 0), `npm.cmd run build` (exit 0), and local smoke test (`GET /health` 200, `POST /api/simulate` 202, invalid type 400, `/overlays/alerts.html` & `/overlays/goals.html` 200, traversal blocked 404, WS received `snapshot`/`event`/`room_status`, SQLite persisted 9 deduplicated events from 8 JSONL replay + 2 duplicate simulated submits). Note: Windows `child.kill("SIGTERM")` terminates forcefully without invoking JS `SIGTERM` handler (`sessions.ended_at` stays `null` on hard kill); interactive `SIGINT` handler is wired in `src/index.ts`.
- **#02 (Verified — 2026-12-24, Hydrogen):** Implemented `src/engine/rule-engine.ts`, `src/engine/action-queue.ts`, minimal cooldown/counter helpers in `src/storage/sqlite.db.ts`, and isolated tests (`tests/rule-engine.test.ts`, `tests/action-queue.test.ts`) on `feature/rule_engine`. Did not modify `package.json` (ran via Node v22 `node:test` + `npx.cmd tsx --test`). Verified `npm.cmd run typecheck` (exit 0), `npm.cmd run build` (exit 0), and 13/13 unit tests passing (`tests 13, pass 13, fail 0`).
- **#03 (Verified — 2026-12-24, Hydrogen):** Implemented `src/actions/audio.action.ts`, `src/actions/tts.action.ts`, `src/actions/overlay.action.ts`, keyed snapshot replay in `src/server/ws-hub.ts`, and 4 zero-CDN XSS-safe overlays (`alerts.html`, `goals.html`, `counters.html`, `widgets.html`) on `feature/overlay_action`. Documented OS TTS env-var passing in `DEC-013`. Verified `npm.cmd run typecheck` (exit 0), `npm.cmd run build` (exit 0), `npx.cmd tsx --test` (13/13 pass), and local smoke test (all 4 overlays HTTP 200 with zero external URLs, WS replayed `snapshot`/`overlay:goal_update`/`overlay:counter_update`/`overlay:widget_state`, audio path checks & TTS filters pass).
- **#04 (Update Note):** Keystroke automation must remain disabled by default until explicitly enabled in config.
- **#05 (Update Note):** Treat connector schema drift as a contained adapter fault; keep replay tests green independently.
- **#06 (Update Note):** Require zero external network calls during `npm test` and offline JSONL replay checks.
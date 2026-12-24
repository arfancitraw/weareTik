# AI_NOTES.md — Operational Notes & Issue Summaries (`weareTik`)

## How Summaries Are Maintained
- **Neon** writes scope assumptions and edge cases before coding.
- **Orchestrator** tracks dependencies and file ownership.
- **Hydrogen** appends concise execution notes, commands run, and `DEC-###` links after every issue edit.

## Issue Tracking Log
| Issue | Status | Latest Decisions | Summary & Verification Notes                                                                          |
| :---- | :----- | :--------------- | :---------------------------------------------------------------------------------------------------- |
| #01   | Draft  | DEC-001..004     | Initial scaffolding plan: `127.0.0.1` server, SQLite init, `EventSource` trait, `POST /api/simulate`. |
| #02   | Draft  | DEC-005, DEC-006 | Rule evaluation, streak/cooldown logic, FIFO queue, isolated unit tests.                              |
| #03   | Draft  | DEC-007, DEC-008 | Local audio/TTS actions, WebSocket hub, Alert/Goal/Counter/Widget overlays.                           |
| #04   | Draft  | DEC-009          | Flagged integrations: webhooks, keystroke simulation, OBS WebSocket, chatbot, song queue.             |
| #05   | Draft  | DEC-010          | Live TikTok connector adapter, reconnect/backoff, gift caching, session metrics.                      |
| #06   | Draft  | DEC-011          | Full test matrix, replay soak verification, security & local-bind audit.                              |

## Detailed Per-Issue Notes
- **#01 (Draft):** Ready for Neon review. No runtime code committed yet.
- **#02 (Update Note):** Edge cases flagged for rapid gift streaks and duplicate `eventId` idempotency.
- **#03 (Update Note):** Overlay reconnection logic must replay latest `goal_update` and `counter_update` snapshots on socket open.
- **#04 (Update Note):** Keystroke automation must remain disabled by default until explicitly enabled in config.
- **#05 (Update Note):** Treat connector schema drift as a contained adapter fault; keep replay tests green independently.
- **#06 (Update Note):** Require zero external network calls during `npm test` and offline JSONL replay checks.
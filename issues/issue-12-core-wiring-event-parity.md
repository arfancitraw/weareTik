# Issue #12 — Core Runtime Wiring & Full TikTok Event Parity (`weareTik` v0.4)

- **Status:** In Progress
- **Related Decisions:** `DEC-001`..`DEC-023` (closes `DEC-016` wiring & clock items)
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Extend `LiveEventType` (`subscribe`, `team_member`, `viewer_count`) and `LiveEventUser` (`profilePictureUrl`, `isModerator`, `isSubscriber`, `teamLevel`) in `src/connectors/event-source.ts`.
2. Enrich `src/connectors/tiktok-live.adapter.ts` with `skipFetchRoomIdFromEulerRoute = true`, readable error logs, avatar/role/gift-picture/coin extraction, and `subscribe`/`roomUser`/`superFan` event mapping.
3. Fix `lastSentByHost` `undefined` check in `src/actions/webhook.action.ts`.
4. Add queue control routes (`GET /api/queue`, `POST /api/queue/pause`, `POST /api/queue/resume`, `POST /api/queue/clear`) to `src/server/http-server.ts`.
5. Fully wire `RuleEngine`, `ActionQueue`, P0/P1 action handlers, `PresetManager`, `giftCache`, `viewer_points`, and all HTTP callbacks into `src/index.ts` with clean teardown on `SIGINT`/`SIGTERM`.
6. Add isolated unit/integration tests in `tests/core-wiring.test.ts`.

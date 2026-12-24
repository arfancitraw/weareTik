# Issue #09 — Auto-Reply Chatbot, Viewer Points & Persistent Song Queue (`weareTik` v0.2)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-014`, `DEC-017`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS / zero mandatory Spotify API keys)

> **Baseline Context (Building on Issue #04):**
> Basic fail-closed implementations of `src/actions/chatbot.action.ts` and `src/actions/song-queue.action.ts` (JSON-file persistence) already landed in Issue #04 (`DEC-014`). Issue #09 adds SQLite-backed `viewer_points` (with idempotent `eventId` tracking) and `song_queue` tables, enriches `chatbot.action.ts` with template interpolation (`{user}`, `{points}`, `{level}`, `{message}`, `{command}`), adds SQLite persistence + per-user pending caps + state transitions (`pending`, `playing`, `skipped`, `done`) to `song-queue.action.ts` (keeping JSON fallback backward-compatible for existing tests), adds 5 local HTTP management routes, and creates dedicated test suites.

---

## 1. Reference Sources & Authority Order
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`docs/challenge-specification.md`](../docs/challenge-specification.md) *(Section 3: Integrations & Controls, Section 5: Canonical Event Schema)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-014`, `DEC-017`)
4. [`issues/issue-09-chatbot-points-song-queue.md`](./issue-09-chatbot-points-song-queue.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Scoped File Ownership (Do Not Edit Outside Scope)
| File | Action | Responsibility |
| :--- | :--- | :--- |
| `src/storage/sqlite.db.ts` | Edit | Add `viewer_points`, `points_events` (idempotency ledger), and `song_queue` tables + parameterized helpers (`awardPoints`, `getViewerPoints`, `getTopViewers`, `spendPoints`, `enqueueSong`, `listSongs`, `skipSong`, `clearSongs`, `updateSongStatus`, `resetCommunityTables`). |
| `src/config/load-config.ts` | Edit (Minimal) | Validate chatbot blacklist/cooldowns, point-award weights, `song_queue_per_user_limit`, and `points_level_base`. |
| `src/actions/chatbot.action.ts` | Harden | Template interpolation (`{user}`, `{points}`, `{level}`, `{message}`, `{command}`), blacklist scrubbing, per-rule/per-user rate limits, `executeChatbotAction(job, deps)`. |
| `src/actions/song-queue.action.ts` | Harden | Support optional SQLite `SongQueueStore` (keeping JSON fallback backward-compatible), duplicate `normalized_key`, max queue + per-user pending caps, status transitions (`pending`/`playing`/`skipped`/`done`), `executeSongEnqueueAction(job, deps)`. |
| `src/server/http-server.ts` | Edit (Minimal) | Add `GET /api/points`, `GET /api/points/:uniqueId`, `GET /api/songs`, `POST /api/songs/:id/skip`, `DELETE /api/songs` via optional callbacks. |
| `tests/chatbot.action.test.ts` | Create | Disabled no-op, template interpolation, blacklist scrubbing, per-user/per-rule rate limits, transport error isolation. |
| `tests/song-queue.action.test.ts` | Create | Disabled no-op, duplicate rejection, max queue/user caps, skip/clear transitions, persistence across simulated DB reopen. |
| `AI_NOTES.md` | Update | Issue #09 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for point-level formula or song-queue storage choices. |

---

## 3. Technical Requirements & Schema Contracts

### 3.1 SQLite Tables (`src/storage/sqlite.db.ts`)
Add idempotently inside `initSchema()`:
- `viewer_points`:
  - `user_id TEXT PRIMARY KEY`
  - `unique_id TEXT NOT NULL`
  - `nickname TEXT NOT NULL`
  - `points INTEGER NOT NULL DEFAULT 0`
  - `level INTEGER NOT NULL DEFAULT 1`
  - `updated_at_ms INTEGER NOT NULL`
- `points_events` *(idempotency ledger preventing double-awards on replay)*:
  - `event_id TEXT PRIMARY KEY`
  - `user_id TEXT NOT NULL`
  - `delta INTEGER NOT NULL`
  - `created_at_ms INTEGER NOT NULL`
- `song_queue`:
  - `id TEXT PRIMARY KEY`
  - `event_id TEXT UNIQUE`
  - `requested_by TEXT`
  - `query_or_url TEXT NOT NULL`
  - `normalized_key TEXT NOT NULL`
  - `status TEXT NOT NULL` (`pending` | `playing` | `skipped` | `done`)
  - `created_at_ms INTEGER NOT NULL`

Level formula (deterministic):
`level = Math.floor(Math.sqrt(Math.max(0, points) / Math.max(1, levelBase))) + 1` (default `levelBase = 100`).

### 3.2 Chatbot Action (`src/actions/chatbot.action.ts`)
- Default off (`enabled = false` → `{ executed: false, reason: "feature_disabled" }`).
- Export `renderChatbotTemplate(template, ctx)` supporting `{user}`, `{points}`, `{level}`, `{message}`, `{command}`.
- Word-blacklist check before sending reply.
- Per-rule, global, and per-user rate limits using injectable `now: () => number` (fix `undefined` check instead of `0` so epoch-low fake clocks work cleanly!).
- Export `executeChatbotAction(job, deps)`.

### 3.3 Song Queue Action (`src/actions/song-queue.action.ts`)
- Default off (`enabled = false` → `{ executed: false, reason: "feature_disabled" }`).
- Support both existing JSON-file mode (Issue #04 backward compatibility) and SQLite `SongQueueStore` mode (Issue #09).
- Enforce:
  - Duplicate-track protection on `normalized_key` among active (`pending` / `playing`) rows.
  - `maxSize` total pending/playing cap.
  - `perUserLimit` pending cap per `requested_by`.
  - State transitions: `pending` → `playing` | `skipped` | `done`.
- Export `executeSongEnqueueAction(job, deps)`.

### 3.4 Local HTTP Routes (`src/server/http-server.ts`)
Add optional callbacks on `LocalHttpServerOptions`:
- `GET /api/points` (supports optional `?limit=`)
- `GET /api/points/:uniqueId`
- `GET /api/songs`
- `POST /api/songs/:id/skip`
- `DELETE /api/songs`
Return `501` when not wired, `404` when viewer/song not found, `200` on success.

---

## 4. Verification Checklist & Acceptance Criteria
- [ ] Disabled `chat_reply` and `song_enqueue` jobs no-op cleanly with zero DB mutations or transport calls.
- [ ] Viewer points and levels persist across restarts and ignore duplicate `eventId` replays.
- [ ] `spendPoints()` rejects negative balance safely.
- [ ] Song queue enforces max length, per-user pending limit, duplicate-track protection, and skip/clear transitions across simulated DB reopen.
- [ ] `npm run typecheck`, `npm run build`, and `npm test` pass with zero errors.
- [ ] Update [`AI_NOTES.md`](../AI_NOTES.md) (Issue #09 → `Verified`) and append `DEC-###` in [`docs/DECISIONS.md`](../docs/DECISIONS.md).

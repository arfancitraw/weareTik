# Issue #06 — End-to-End Verification, Replay Soak Tests & Security Audit (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-015` (especially `DEC-011`)
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero external network calls during tests or soak runs)

> **Prerequisite Notes:**
> 1. `docs/challenge-specification.md` is still absent from this repository; verify against [`CLAUDE.md`](../CLAUDE.md), [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-015`), and the contracts implemented in Issues #01–#05.
> 2. `package.json` has no `"test"` script and is outside strict file ownership; run tests via `npx tsx --test tests/*.test.ts` (Node v22 built-in `node:test`).

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001` to `DEC-015`)
4. [`issues/issue-06-verification-hardening.md`](./issue-06-verification-hardening.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Validate `weareTik` end-to-end before marking the lite release ready:
- Automated unit & integration tests across Issues #01–#05 (`EventBus` → `RuleEngine` → `ActionQueue` → `Overlay`/`Audio`/`TTS`/integrations, `TikTokLiveAdapter` with mocked Webcast streams, `SqliteStore` persistence, `WsHub` snapshot replay, and `LocalHttpServer` routes).
- Offline JSONL replay soak runner (`scripts/verify-local.ts`) verifying burst load, reconnect behavior, zero `WsHub` message drops, zero stuck `ActionQueue` jobs, and stable heap memory.
- Local security & asset-isolation audit (`127.0.0.1` loopback enforcement, zero secrets/DB paths under `public/`, zero external CDN URLs in overlays, path-traversal blocking, and fail-closed defaults on all Phase 2 integrations).

### Out of Scope (Do Not Edit Unless a Failing Test Proves a Bug)
- Do **not** modify core files under `src/` unless a concrete bug or leak is proven by a failing test; if a fix is required, document the exact root cause and append a `DEC-###` entry in `docs/DECISIONS.md`.
- Do **not** make external network requests or install paid/cloud test tooling.

---

## 3. Scoped File Ownership

| File | Action | Responsibility |
| :--- | :--- | :--- |
| `tests/rule-engine.test.ts` | Keep / Expand | Rule engine, dedupe, streaks, cooldowns, session counters (`DEC-011`). |
| `tests/action-queue.test.ts` | Keep / Expand | FIFO priority, burst, overflow, pause/resume/clear, error isolation, timeout. |
| `tests/actions-and-security.test.ts` | Create | Tests for `audio.action`, `tts.action` (role/template/blacklist), `overlay.action`, all 5 flagged integrations (fail-closed, webhook retry/timeout, keystroke, OBS offline backoff, chatbot rate-limit, song-queue persistence), and security/asset-isolation checks. |
| `tests/connectors-and-integration.test.ts` | Create | Tests for `TikTokLiveAdapter` (mocked Webcast, `gift_cache` fallback, backoff+jitter reconnect, `streamEnd`), `ReplayAdapter`, `SqliteStore` (`gift_cache`/`sessions`), `WsHub` snapshot replay, and `LocalHttpServer` HTTP routes + path-traversal blocking. |
| `scripts/verify-local.ts` | Create | Deterministic offline replay soak & security audit runner (burst events, WS reconnect snapshot replay, queue drain verification, heap usage delta check, static `public/` audit). |
| `AI_NOTES.md` | Update | Final Issue #06 status (`Verified` or `Blocked`), audit summary, and deferred P1 notes. |
| `docs/DECISIONS.md` | Update | Final `DEC-###` release-readiness note (and any bug-fix rationale if applicable). |

---

## 4. Test & Soak Coverage Matrix

### 4.1 Isolated Test Hygiene (`DEC-011`)
- Every test case must create a fresh `new SqliteStore(":memory:")` or temp file path in `beforeEach` and close/clean up in `afterEach`.
- Zero external network calls (use mocked `fetchFn`, mocked `WebcastClientLike`, injectable `AudioPlayer`/`TtsSynthesizer`/`KeystrokeSender`/`ObsClient`/`ChatReplySender`).

### 4.2 Offline Replay Soak Runner (`scripts/verify-local.ts`)
1. Spin up `SqliteStore(":memory:")` (or temp DB deleted in `finally`), `EventBus`, `RuleEngine`, `ActionQueue`, `OverlayActionHandler`, `LocalHttpServer` bound to `127.0.0.1` (ephemeral/local port), and `WsHub`.
2. Connect a WebSocket client, ingest a burst of e.g. **500** events (including mixed `chat`, `like`, `follow`, `share`, gift streaks `repeatEnd: false` & `true`, and duplicate `eventId`s).
3. Disconnect and reconnect a second WebSocket client mid-run to verify snapshot replay (`snapshot`, `overlay:goal_update`, `overlay:counter_update`, `overlay:widget_state`).
4. Drain `ActionQueue` and assert:
   - Zero stuck/in-flight jobs after `drain()`.
   - Zero dropped jobs (`stats.dropped === 0`).
   - Exact deduplicated event count in SQLite `events_log`.
   - Zero `WsHub` client errors and valid JSON envelope on every received frame.
   - Record before/after `process.memoryUsage().heapUsed` delta (no runaway leak).
5. Run local security & asset-isolation audit:
   - Confirm `loadConfig([])` binds strictly to `127.0.0.1` and rejects non-loopback hosts when `allow_non_local = false`.
   - Scan `public/` recursively: assert zero `.sqlite`, `.db`, `.env`, `.pem`, `.key`, or secret-named files exist under `public/`.
   - Fetch `/overlays/alerts.html`, `/overlays/goals.html`, `/overlays/counters.html`, `/overlays/widgets.html`: assert HTTP `200` and zero `http://` or `https://` URLs inside HTML/CSS/JS.
   - Confirm path traversal (`../package.json`, `%2e%2e/package.json`) is blocked (`403`/`404`).
6. Cleanly shut down `WsHub`, `LocalHttpServer`, and `SqliteStore`.

---

## 5. Verification Checklist & Acceptance Criteria

Run and report the **exact output** for all 5 checks:

1. **Typecheck:** `npm run typecheck` (expected: exit `0`)
2. **Build:** `npm run build` (expected: exit `0`)
3. **Full Test Suite:** `npx tsx --test tests/*.test.ts` (expected: exit `0`, all suites pass, zero external network calls)
4. **Offline Replay Soak Run:** `npx tsx scripts/verify-local.ts` (expected: exit `0`, zero WS drops, zero stuck `ActionQueue` jobs, stable memory delta)
5. **Security & Asset-Isolation Audit:** Confirm `127.0.0.1` default bind, zero secrets/DB files under `public/`, zero external CDN URLs in `/overlays/*`, and traversal blocked.

---

## 6. Required Report Back & Update Protocol

1. Concise summary of created/modified tests or audit scripts.
2. Exact pass/fail output for all 5 verification checks (including any warnings or deferred P1 items such as optional `tiktok-live-connector` live-room check, Windows `SIGTERM` caveat, or adding `"test"` script to `package.json`).
3. Update [`AI_NOTES.md`](../AI_NOTES.md): change Issue #06 status to `Verified` or `Blocked`.
4. Append a final numbered `DEC-###` release-readiness note in [`docs/DECISIONS.md`](../docs/DECISIONS.md).

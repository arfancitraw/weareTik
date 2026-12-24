# Issue #05 — Live TikTok Connector Adapter (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-010`, `DEC-012`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (no credentials required, no paid signing APIs mandatory)

> **Prerequisite Notes:**
> 1. `docs/challenge-specification.md` is referenced in `CLAUDE.md` and the handoff authority order, but is not yet present in this repository. Use [`src/connectors/event-source.ts`](../src/connectors/event-source.ts), [`src/storage/sqlite.db.ts`](../src/storage/sqlite.db.ts), and [`src/server/http-server.ts`](../src/server/http-server.ts) as the working baseline.
> 2. `package.json` and `src/connectors/event-source.ts` are **outside** scoped file ownership. To keep `typecheck`/`build`/offline tests 100% self-contained without installing external packages inside Issue #05:
>    - Define a clean internal `WebcastClientLike` / `WebcastClientFactory` interface inside `tiktok-live.adapter.ts` for dependency injection (mocked Webcast streams in tests).
>    - Attempt a lazy dynamic `import("tiktok-live-connector")` only when connecting live with no injected factory; report a clear `"connector_unavailable"` status if the optional package is not installed.
>    - Keep `event-source.ts` untouched: emit `room_status` with `"disconnected"` + `message: "ended"` on `streamEnd` (and note any future union extension in `DEC-###`).

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001` to `DEC-004`, `DEC-010`)
4. [`issues/issue-05-live-tiktok-connector.md`](./issue-05-live-tiktok-connector.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Replace the stubbed `TikTokLiveAdapter` with a resilient, isolated live connector that:
- Joins a TikTok LIVE room by `@username` without account credentials.
- Normalizes raw Webcast events (`chat`, `like`, `follow`, `share`, `gift`, `join`, `streamEnd`) into canonical `LiveEvent` payloads.
- Persists and falls back to `gift_cache` in SQLite when incoming gift metadata omits name or coin value.
- Implements exponential backoff + jitter reconnect transitions (`connecting`, `connected`, `reconnecting`, `disconnected`, `error`).
- Adds `gift_cache` and `sessions` aggregation helpers in `src/storage/sqlite.db.ts`.
- Exposes `GET /api/session`, `POST /api/connector/start`, and `POST /api/connector/stop` in `src/server/http-server.ts` (backward-compatible optional hooks).

### Out of Scope (Do Not Implement in Issue #05)
- Editing `src/engine/rule-engine.ts`, `src/engine/action-queue.ts`, `src/index.ts`, `src/connectors/event-source.ts`, or `package.json`.
- Breaking offline `ReplayAdapter` or `POST /api/simulate` flows.
- Requiring TikTok login credentials or paid signing services.

---

## 3. Scoped File Ownership

Do not create or edit files outside the list below:

| File | Action | Responsibility & Key Exports |
| :--- | :--- | :--- |
| `src/connectors/tiktok-live.adapter.ts` | Replace Stub | Full `TikTokLiveAdapter` implementing `EventSource`, injectable `WebcastClientLike` / `WebcastClientFactory`, raw-to-`LiveEvent` normalizers, `gift_cache` fallback, exponential backoff + jitter reconnect loop, clean `stop()`. |
| `src/storage/sqlite.db.ts` | Edit (Minimal) | Add `getGiftCache(giftId)`, `listGiftCache()`, and `getSessionSummary(sessionId)` using parameterized queries. Do not alter existing DDL or methods. |
| `src/server/http-server.ts` | Edit (Minimal) | Add `GET /api/session`, `POST /api/connector/start`, and `POST /api/connector/stop` using optional callbacks in `LocalHttpServerOptions` so existing callers remain valid. |
| `AI_NOTES.md` | Update | Issue #05 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for connector package/dynamic-import strategy, signing/rate-limit caveats, or `room_status` mapping. |

---

## 4. Architecture & Data Flow

```mermaid
flowchart LR
  SDK["WebcastClient (live or mock)"] --> Adapter["TikTokLiveAdapter (DEC-010)"]
  Adapter <-->|"upsert / fallback"| GiftDB["SqliteStore.gift_cache"]
  Adapter -->|"Normalized LiveEvent"| Bus["EventBus"]
  Adapter -->|"room_status + backoff/jitter"| Bus
  API["POST /api/connector/start|stop"] --> Adapter
  Sess["GET /api/session"] --> SessDB["SqliteStore.getSessionSummary"]
```

---

## 5. Technical Specifications

### 5.1 Live Connector Adapter (`src/connectors/tiktok-live.adapter.ts`)
- **Username Normalization:** Accept `@username` or `username`; strip leading `@`, trim whitespace, reject empty/invalid usernames cleanly (`status: "error"`).
- **Isolated Raw Client Contract:**
  ```ts
  export interface WebcastClientLike {
    connect(): Promise<unknown>;
    disconnect(): Promise<void> | void;
    on(event: string, handler: (...args: unknown[]) => void): void;
    off?(event: string, handler: (...args: unknown[]) => void): void;
    removeAllListeners?(): void;
  }

  export type WebcastClientFactory = (username: string) => Promise<WebcastClientLike> | WebcastClientLike;
  ```
- **Gift Cache Interface (duck-typed for `SqliteStore`):**
  ```ts
  export interface GiftCacheStore {
    getGiftCache(giftId: string): { giftId: string; name: string; diamondCount: number; iconPath?: string } | null;
    upsertGiftCache(entry: { giftId: string; name: string; diamondCount: number; iconPath?: string }): void;
  }
  ```
- **Event Normalization (`normalizeWebcastEvent`):**
  Map raw Webcast payloads defensively (never throw on schema drift or missing fields) into canonical `LiveEvent` with `source: "tiktok-live"`:
  - `chat` -> `{ comment }`
  - `like` -> `{ likeCount, totalLikeCount }`
  - `follow` -> `{ followCount: 1 }`
  - `share` -> `{ shareCount: 1 }`
  - `join` (`member`) -> `{}`
  - `gift`:
    - Extract `giftId`, `giftName`, `diamondCount`, `repeatCount`, `repeatEnd`.
    - When incoming `giftName` or `diamondCount` is present and valid, upsert into `gift_cache`.
    - When missing/empty, fall back to `giftCache.getGiftCache(giftId)` so gift name and coin value stay accurate (`DEC-010`).
  - `streamEnd` -> emit `room_status` `{ state: "disconnected", message: "ended" }` and **do not** schedule reconnect.
  - `disconnected` -> if not stopped/ended, transition to `reconnecting` and schedule reconnect.
- **Reconnect Backoff + Jitter:**
  - `calculateBackoffMs(attempt, baseMs, maxMs, randomFn)`:
    `min(maxMs, baseMs * 2 ** (attempt - 1))` plus bounded jitter (e.g., `0..25%`) to avoid thundering-herd retries.
  - Respect `maxReconnectAttempts` (default `10`). After exceeding max attempts, emit `room_status` `{ state: "error", message: "max_reconnect_attempts_reached" }`.
  - Cleanly cancel pending reconnect timer on `stop()` so no dangling handles keep Node alive.
- **Public Control Methods:**
  - `start(usernameOverride?)`: supports restarting with a new `@username` cleanly.
  - `stop()`: disconnects client, clears reconnect timer, removes listeners, emits `disconnected`.
  - `getStatus()`, `getUsername()`, `getReconnectAttempts()`.

### 5.2 SQLite Helpers (`src/storage/sqlite.db.ts`)
Add **only** these parameterized methods (no DDL changes):
- `getGiftCache(giftId: string): GiftCacheEntry | null`
- `listGiftCache(): GiftCacheEntry[]`
- `getSessionSummary(sessionId: string): SessionSummary | null`
  where `SessionSummary = { id: string; source: string; startedAt: string; endedAt: string | null; counters: SessionCounters }` (reusing existing `getSessionCounters(sessionId)`).

### 5.3 HTTP Lifecycle & Session Endpoints (`src/server/http-server.ts`)
Add **optional** callbacks on `LocalHttpServerOptions` so existing callers (`src/index.ts`, smoke tests) keep compiling untouched:
- `getSessionSummary?: () => Record<string, unknown> | null`
- `onConnectorStart?: (username?: string) => Promise<{ started: boolean; username?: string; status?: string; reason?: string }>`
- `onConnectorStop?: () => Promise<{ stopped: boolean; status?: string }>`

New routes:
- `GET /api/session`: returns `200` with `getSessionSummary()` (or fallback `{ sessionId, sourceMode, connectionState, uptimeSec, wsClients }` when callback not supplied).
- `POST /api/connector/start`: parses optional `{ username?: string }` (using existing `64 KB` body cap). Returns `501` if `onConnectorStart` is not wired; otherwise calls it and returns `200` / `400` based on result.
- `POST /api/connector/stop`: returns `501` if `onConnectorStop` is not wired; otherwise calls it and returns `200`.

---

## 6. Security & Reliability Guardrails

- **SDK Isolation (`DEC-010`):** Zero raw Webcast/Protobuf types leak outside `src/connectors/tiktok-live.adapter.ts`.
- **Parameterized SQL Only:** No string concatenation in SQL queries.
- **No Credential Leakage:** Never require or store TikTok cookies/passwords.
- **Loopback Only:** Keep `127.0.0.1` binding intact; do not open extra ports.
- **Schema Drift Containment:** Malformed Webcast packets log a warning and are dropped without crashing the daemon.

---

## 7. Verification Checklist & Acceptance Criteria

Run and report exact output for:
1. `npm run typecheck` (expected: exit `0`, zero errors)
2. `npm run build` (expected: exit `0`)
3. `npx tsx --test tests/*.test.ts` (confirm all existing Issue #02 tests still pass)
4. Local smoke check verifying:
   - Mocked `WebcastClientLike` stream emitting `chat`, `like`, `follow`, `share`, `gift` (both full metadata populating `gift_cache` and sparse metadata falling back to `gift_cache`), `disconnected` → `reconnecting` backoff+jitter transitions, `streamEnd` stopping reconnect, and `stop()` cancelling pending timers.
   - `SqliteStore`: `getGiftCache`, `listGiftCache`, `getSessionSummary` persistence & parameterized lookup.
   - `LocalHttpServer`: `GET /api/session`, `POST /api/connector/start`, `POST /api/connector/stop` (plus regression check on `GET /health`, `POST /api/simulate`, and offline `ReplayAdapter`).

---

## 8. Required Report Back & Update Protocol

1. Concise summary of created/modified files.
2. Exact verification command outputs (pass/fail + any warnings).
3. Update [`AI_NOTES.md`](../AI_NOTES.md): change Issue #05 status to `Verified` or `In Review`, append date, actor, commands run, and summary notes.
4. Append a numbered `DEC-###` entry in [`docs/DECISIONS.md`](../docs/DECISIONS.md) for connector package/dynamic-import strategy, signing/rate-limit caveats, or `room_status` mapping.

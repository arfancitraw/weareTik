# Issue #01 — Scaffolding & Local Core Runtime (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`, `DEC-002`, `DEC-003`, `DEC-004`
- **Target Runtime:** Node.js (LTS) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (no paid SaaS APIs, no external CDN)

> **Prerequisite Note (Missing Document):** `docs/challenge-specification.md` is referenced in `CLAUDE.md` and the handoff authority order, but is not yet present in this repository. Use the canonical `LiveEvent`, `EventSource`, SQLite schema, and HTTP/WS contracts defined below as the working baseline for Issue #01. If `docs/challenge-specification.md` is added later, reconcile any field-name differences via a new `DEC-###` entry in `docs/DECISIONS.md`.

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001` to `DEC-004`)
4. [`issues/issue-01-scaffolding-local-core.md`](./issue-01-scaffolding-local-core.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Initialize the local-first `weareTik` daemon bound strictly to `127.0.0.1` with:
- Strict TypeScript project scaffolding (`package.json`, `tsconfig.json`, TOML config example, JSONL fixture).
- Idempotent SQLite initialization (`sessions`, `events_log`, `gift_cache`, `cooldowns`).
- Decoupled `EventSource` interface, working offline `ReplayAdapter`, and stubbed `TikTokLiveAdapter` with reconnect hooks.
- Internal typed `EventBus` routing normalized `LiveEvent` and `room_status` events.
- Minimal local HTTP server (`GET /health`, `POST /api/simulate`, static serving for `/overlays/*`).
- WebSocket hub broadcasting live/replayed events to self-contained local overlays (`alerts.html`, `goals.html`).
- Graceful `SIGINT` / `SIGTERM` shutdown.

### Out of Scope (Do Not Implement in Issue #01)
- Rule evaluation engine (`rule-engine.ts`), streak/cooldown evaluation, and FIFO `ActionQueue` (Issue #02).
- Local audio playback, TTS engine integration, and word blacklist (Issue #03).
- Webhooks, keystroke automation, OBS WebSocket, chatbot replies, song queue (Issue #04).
- Wiring an actual unofficial TikTok LIVE SDK package (Issue #05).
- Full automated test matrix / soak test suite (Issue #06).

---

## 3. Scoped File Ownership

Do not create or edit files outside the list below:

| File | Action | Responsibility & Key Exports |
| :--- | :--- | :--- |
| `package.json` | Create | Project metadata, scripts (`typecheck`, `build`, `start`, `dev`, `replay`), minimal dependencies. |
| `tsconfig.json` | Create | Strict TypeScript config (`"strict": true`, `rootDir: "src"`, `outDir: "dist"`). |
| `config/rules.example.toml` | Create | Default local config (`server.host = "127.0.0.1"`, port, db path, replay path, feature flags off). |
| `fixtures/sample-stream.jsonl` | Create | Deterministic offline event stream covering `room_status`, `chat`, `like`, `follow`, `gift`. |
| `src/index.ts` | Create | Bootstrap daemon: load config, init SQLite, start HTTP/WS, start selected adapter, wire shutdown hooks. |
| `src/config/load-config.ts` | Create | Parse & validate TOML config + env overrides; enforce `127.0.0.1` unless explicitly overridden. |
| `src/storage/sqlite.db.ts` | Create | Open SQLite DB, run idempotent DDL, expose typed helpers (`createSession`, `insertEvent`, `upsertGiftCache`, `close`). |
| `src/connectors/event-source.ts` | Create | Canonical `LiveEvent`, `RoomStatusEvent`, `ConnectionState`, and `EventSource` interface contracts. |
| `src/connectors/replay.adapter.ts` | Create | `ReplayAdapter` reading `fixtures/sample-stream.jsonl` line-by-line with optional playback delay. |
| `src/connectors/tiktok-live.adapter.ts` | Create | Stubbed `TikTokLiveAdapter` implementing `EventSource` with reconnect/backoff hook placeholders. |
| `src/engine/event-bus.ts` | Create | Typed pub/sub `EventBus` decoupling adapters from HTTP/WS/storage subscribers. |
| `src/server/http-server.ts` | Create | Local HTTP server: `GET /health`, `POST /api/simulate`, static `/overlays/*` (and `/assets/*` if present). |
| `src/server/ws-hub.ts` | Create | WebSocket hub managing clients, JSON envelopes, broadcast helpers, and clean teardown. |
| `public/overlays/alerts.html` | Create | Zero-CDN self-contained alert overlay subscribing to `ws-hub` with auto-reconnect. |
| `public/overlays/goals.html` | Create | Zero-CDN self-contained goal bar overlay subscribing to `ws-hub` with auto-reconnect. |
| `AI_NOTES.md` | Update | Status & verification log for Issue #01 only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` only if deviating from `DEC-001`..`DEC-004`. |

---

## 4. Architecture & Data Flow

```mermaid
flowchart LR
  Replay["ReplayAdapter (JSONL)"] --> Bus["EventBus"]
  Stub["TikTokLiveAdapter (Stub)"] --> Bus
  Sim["POST /api/simulate"] --> Bus
  Bus --> DB["SQLite (events_log, sessions)"]
  Bus --> WS["WsHub (127.0.0.1/ws)"]
  WS --> Alerts["/overlays/alerts.html"]
  WS --> Goals["/overlays/goals.html"]
```

---

## 5. Technical Specifications

### 5.1 Tooling & Dependencies (`package.json`, `tsconfig.json`)
- **Node.js:** LTS (`>=20` recommended; declare `"engines": { "node": ">=20" }`).
- **Module System:** Choose ESM (`"type": "module"`) or CommonJS consistently across `package.json` and `tsconfig.json`.
- **Scripts (Required):**
  - `typecheck`: `tsc --noEmit`
  - `build`: `tsc -p tsconfig.json`
  - `start`: `node dist/index.js`
  - `dev`: run `src/index.ts` directly (e.g., `tsx src/index.ts`)
  - `replay`: run daemon with replay mode enabled against `fixtures/sample-stream.jsonl`
- **Minimal Zero-Cost Dependencies:**
  - `ws` (+ `@types/ws`) for WebSocket server.
  - `better-sqlite3` (+ `@types/better-sqlite3`) for synchronous local SQLite — *or* Node built-in `node:sqlite` if runtime is Node 22+ LTS and you prefer zero native builds (log a `DEC-012` if choosing `node:sqlite`).
  - Lightweight TOML parser (e.g., `smol-toml` or `@iarna/toml`).
  - `typescript`, `tsx`, `@types/node` as `devDependencies`.
- **Compiler Options:** `"strict": true`, `"noImplicitOverride": true`, `"noUncheckedIndexedAccess": true`, `"skipLibCheck": true`, `"esModuleInterop": true`, `"outDir": "dist"`, `"rootDir": "src"`.

### 5.2 Configuration (`config/rules.example.toml` & `src/config/load-config.ts`)
Example sections to include:
```toml
[server]
host = "127.0.0.1"
port = 3100
allow_non_local = false

[storage]
db_path = "./data/wearetik.sqlite"

[source]
mode = "replay" # "replay" | "mock" | "tiktok-live"
replay_file = "./fixtures/sample-stream.jsonl"
replay_interval_ms = 500
tiktok_username = ""

[features]
webhooks_enabled = false
keystrokes_enabled = false
obs_enabled = false
chatbot_enabled = false
song_queue_enabled = false
```
Validation rules in `load-config.ts`:
- Resolve config path from CLI arg / `WEARETIK_CONFIG` env / fallback `config/rules.toml` -> `config/rules.example.toml`.
- Reject non-loopback `host` values unless `allow_non_local === true` (and log a warning if overridden).
- Validate `port` is an integer in `1..65535`.
- Create parent directory for `db_path` safely before opening SQLite (unless `db_path === ":memory:"`).

### 5.3 Canonical Contracts (`src/connectors/event-source.ts`)
```ts
export type EventSourceMode = "replay" | "mock" | "tiktok-live";

export type LiveEventType = "chat" | "like" | "follow" | "share" | "gift" | "join" | "room_status";

export type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "disconnected" | "error";

export interface LiveEventUser {
  userId: string;
  uniqueId: string;
  nickname: string;
}

export interface LiveEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: LiveEventType;
  sessionId: string;
  timestamp: string; // ISO-8601
  source: EventSourceMode | "simulate";
  user?: LiveEventUser;
  payload: TPayload;
}

export interface RoomStatusPayload {
  state: ConnectionState;
  attempt?: number;
  message?: string;
}

export interface EventSource {
  readonly mode: EventSourceMode;
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): ConnectionState;
  onEvent(handler: (event: LiveEvent) => void): () => void;
  onStatus(handler: (status: RoomStatusPayload) => void): () => void;
}
```

### 5.4 SQLite Schema (`src/storage/sqlite.db.ts`)
Initialize idempotently with `CREATE TABLE IF NOT EXISTS` inside a transaction (enable `WAL` mode for local reliability):
- `sessions`: `id TEXT PRIMARY KEY`, `source TEXT NOT NULL`, `started_at TEXT NOT NULL`, `ended_at TEXT`, `metadata_json TEXT`
- `events_log`: `event_id TEXT PRIMARY KEY`, `session_id TEXT NOT NULL`, `type TEXT NOT NULL`, `source TEXT NOT NULL`, `user_id TEXT`, `unique_id TEXT`, `payload_json TEXT NOT NULL`, `created_at TEXT NOT NULL`, `FOREIGN KEY (session_id) REFERENCES sessions(id)`
  - Add index: `idx_events_log_session_time (session_id, created_at)`
- `gift_cache`: `gift_id TEXT PRIMARY KEY`, `name TEXT NOT NULL`, `diamond_count INTEGER NOT NULL DEFAULT 0`, `icon_path TEXT`, `updated_at TEXT NOT NULL`
- `cooldowns`: `cooldown_key TEXT PRIMARY KEY`, `expires_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`

Use `INSERT OR IGNORE` for `events_log` so duplicate `eventId` deliveries are safely idempotent. Expose a clean `close()` method invoked during shutdown.

### 5.5 Event Bus (`src/engine/event-bus.ts`)
- Lightweight typed pub/sub class (no external dependency needed; wrap `EventEmitter` or `Set<listener>`).
- Channels: `event` (`LiveEvent`) and `status` (`RoomStatusPayload`).
- Every `on(...)` returns an `unsubscribe()` function to prevent listener leaks during teardown.
- Catch and log subscriber errors so one failing listener does not crash the event pipeline.

### 5.6 Adapters
- **`src/connectors/replay.adapter.ts` (`ReplayAdapter`):**
  - Streams `fixtures/sample-stream.jsonl` line-by-line (skip blank lines and `#` comments if any).
  - Parses JSON safely; malformed lines log a warning and are skipped without crashing.
  - Fills defaults (`sessionId`, `source: "replay"`, `timestamp`, `eventId` if absent) so fixture lines stay readable.
  - Respects `replay_interval_ms` delay and cancels cleanly when `stop()` is called (`AbortController` or timer cleanup).
  - Emits `room_status` transitions: `connecting` -> `connected` -> `disconnected` (when EOF reached or stopped).
- **`src/connectors/tiktok-live.adapter.ts` (`TikTokLiveAdapter`):**
  - Implements `EventSource` with **no external TikTok SDK import** in Issue #01.
  - Contains clean hook stubs: `connect()`, `scheduleReconnect(attempt)` (exponential backoff formula helper ready for Issue #05), `disconnect()`, and emits `room_status` (`disconnected` with message `"TikTokLiveAdapter stubbed in Issue #01"`).

### 5.7 Fixture (`fixtures/sample-stream.jsonl`)
Include at least 6–8 deterministic JSONL lines covering:
1. `room_status` (`connected`)
2. `chat` (normal message)
3. `like` (batch like count)
4. `follow`
5. `gift` with `repeatEnd: false` (mid-streak)
6. `gift` with `repeatEnd: true` (streak completed, coin value)
7. `share`
8. `room_status` (`disconnected`)

### 5.8 HTTP Server (`src/server/http-server.ts`)
Bind strictly to `config.server.host` (default `127.0.0.1`) and `config.server.port`.
- `GET /health` -> `200 application/json`:
  `{ status: "ok", uptimeSec, sourceMode, connectionState, sessionId, wsClients }`
- `POST /api/simulate`:
  - Accept JSON body with a size cap (e.g., `64 KB`; return `413` if exceeded).
  - Validate required `type` field against `LiveEventType` (return `400` on invalid JSON or unknown `type`).
  - Normalize into `LiveEvent` with `source: "simulate"` and generated `eventId` if omitted, publish to `EventBus`, return `202 { accepted: true, eventId }`.
- `GET /overlays/*` (and optional `GET /assets/*`):
  - Resolve static files strictly under `public/overlays` (prevent path traversal via normalized path prefix check; return `403`/`404` otherwise).
  - Serve with proper `Content-Type` headers (`text/html`, `text/css`, `application/javascript`, etc.) and zero external CDN links.

### 5.9 WebSocket Hub (`src/server/ws-hub.ts`)
- Attach to the same HTTP server on path `/ws` (`ws://127.0.0.1:<port>/ws`) — do not open a separate public port.
- Standard JSON message envelope:
  ```json
  { "type": "event" | "room_status" | "snapshot", "timestamp": "ISO-8601", "data": {} }
  ```
- Send an initial `snapshot` frame on client connect (current `connectionState`, `sessionId`, and recent/latest goal counter placeholder so overlays render immediately).
- Broadcast incoming `EventBus` events and `room_status` updates to all `OPEN` clients.
- Maintain a heartbeat (`ping`/`pong`) interval and clear the timer + terminate sockets cleanly on `close()`.

### 5.10 Local Overlays (`public/overlays/alerts.html`, `public/overlays/goals.html`)
- Pure HTML/CSS/vanilla JS in each file — **no external fonts, icons, or CDN scripts**.
- Transparent body background suitable for OBS Browser Source.
- Connect to `ws://${location.host}/ws` with exponential-backoff auto-reconnect and small connection status indicator.
- `alerts.html`: Displays incoming `chat`, `follow`, `gift`, `like`, `share` events as temporary animated alert cards (showing streak count / `repeatEnd` state for gifts).
- `goals.html`: Tracks running session totals (e.g., gifts/coins or likes goal bar) from `snapshot` + live `event` frames with progress bar and numeric counter.

### 5.11 Bootstrap & Shutdown (`src/index.ts`)
Startup order:
1. Load & validate config.
2. Open SQLite DB & run idempotent schema init; create a new `sessions` row.
3. Instantiate `EventBus`, wire persistence subscriber (`events_log`) and `WsHub` broadcast subscriber.
4. Start HTTP server + `WsHub` bound to `127.0.0.1:<port>`.
5. Select adapter (`replay` -> `ReplayAdapter`, `tiktok-live` -> `TikTokLiveAdapter`) and call `start()`.
6. Print concise startup log with URLs (`/health`, `/api/simulate`, `/overlays/alerts.html`, `/overlays/goals.html`).

Shutdown order (on `SIGINT` / `SIGTERM`, idempotent guard against double-signal):
1. Stop active `EventSource` adapter.
2. Close `WsHub` (clear heartbeat timer, close client sockets).
3. Close HTTP server.
4. Mark session `ended_at` in SQLite and close DB handle.
5. Exit cleanly with code `0`.

---

## 6. Recommended Implementation Order

1. `package.json`, `tsconfig.json`, `config/rules.example.toml`, `fixtures/sample-stream.jsonl`
2. `src/connectors/event-source.ts`, `src/config/load-config.ts`
3. `src/storage/sqlite.db.ts`, `src/engine/event-bus.ts`
4. `src/connectors/replay.adapter.ts`, `src/connectors/tiktok-live.adapter.ts`
5. `src/server/ws-hub.ts`, `src/server/http-server.ts`
6. `public/overlays/alerts.html`, `public/overlays/goals.html`
7. `src/index.ts`
8. Run verification commands & update `AI_NOTES.md` (and `docs/DECISIONS.md` if needed).

---

## 7. Edge Cases & Security Guardrails

- **Loopback enforcement:** Reject binding to `0.0.0.0` / LAN IP unless `allow_non_local = true` is explicitly configured.
- **Path traversal:** Reject `GET /overlays/../../etc/passwd` or encoded `..` segments outside `public/`.
- **Payload limits & malformed input:** Cap `POST /api/simulate` body size (`64 KB`), handle invalid JSON cleanly with `400` instead of crashing.
- **Duplicate `eventId`:** SQLite `events_log` must deduplicate silently via `INSERT OR IGNORE` without throwing.
- **Replay cancellation:** Calling `stop()` mid-replay must clear pending timers so Node exits immediately without hanging handles.
- **Malformed JSONL lines:** Log line number and skip; keep replaying remaining valid lines.
- **WebSocket backpressure / closed sockets:** Check `socket.readyState === WebSocket.OPEN` before `send()`.

---

## 8. Verification Checklist & Acceptance Criteria

Run and report the exact output for every check below:

1. **Typecheck:**
   ```bash
   npm run typecheck
   ```
   Expected: exit code `0`, zero TypeScript errors.
2. **Build:**
   ```bash
   npm run build
   ```
   Expected: exit code `0`, compiled JS emitted under `dist/`.
3. **Local Smoke Check:**
   - Start daemon bound to `127.0.0.1` (confirm in log/listener).
   - `GET http://127.0.0.1:<port>/health` returns HTTP `200` with JSON status.
   - `POST http://127.0.0.1:<port>/api/simulate` with a sample JSON event returns HTTP `202` and broadcasts to `/ws`.
   - `fixtures/sample-stream.jsonl` replay emits events persisted into SQLite `events_log` and received by WebSocket / `/overlays/alerts.html` & `/overlays/goals.html`.
   - Path traversal check (`GET /overlays/../package.json`) returns `403` or `404`.
   - Sending `SIGINT` / `SIGTERM` shuts down cleanly with exit code `0` and updates `sessions.ended_at`.

---

## 9. Required Report Back & Update Protocol

1. Provide a concise summary of created/modified files.
2. Include exact verification command outputs (pass/fail + any warnings).
3. Update `AI_NOTES.md`: change Issue #01 status to `Verified` or `In Review`, append date, actor, commands run, and summary notes.
4. Append a numbered `DEC-###` entry in `docs/DECISIONS.md` **only if** implementation deviated from `DEC-001`..`DEC-004` (e.g., choosing `node:sqlite` over `better-sqlite3`, or ESM vs CJS details).

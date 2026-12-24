# Issue #04 — Flagged Integrations (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-009`, `DEC-011`, `DEC-012`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS APIs, zero external dependencies required)

> **Prerequisite Notes:**
> 1. `docs/challenge-specification.md` is referenced in `CLAUDE.md` and the handoff authority order, but is not yet present in this repository. Use [`src/engine/rule-engine.ts`](../src/engine/rule-engine.ts) (`ActionJob`), [`src/config/load-config.ts`](../src/config/load-config.ts), and the contracts below as the working baseline. Reconcile any future differences via a new `DEC-###` entry in `docs/DECISIONS.md`.
> 2. `package.json` still has no `"test"` script and is outside strict file ownership; run existing tests via `npx tsx --test tests/*.test.ts`.

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-009`)
4. [`issues/issue-04-integrations-controls.md`](./issue-04-integrations-controls.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Implement Phase 2 modular `ActionJob` adapters behind explicit feature flags and strict allowlists (`DEC-009`):
- HTTP webhook dispatcher (`webhook_post`)
- OS keystroke simulator (`keystroke_send`)
- OBS WebSocket scene/source controller (`obs_action`)
- Auto-reply chatbot adapter (`chat_reply`)
- Persistent local song request queue (`song_enqueue`)
- Config validation for feature flags and allowlists in `src/config/load-config.ts`

### Out of Scope (Do Not Implement in Issue #04)
- Editing `src/index.ts`, `src/engine/action-queue.ts`, `src/server/*`, `src/storage/sqlite.db.ts`, or `package.json`.
- Live TikTok connector SDK wiring (Issue #05).
- Paid SaaS APIs or mandatory external cloud services.

---

## 3. Scoped File Ownership

Do not create or edit files outside the list below:

| File | Action | Responsibility & Key Exports |
| :--- | :--- | :--- |
| `src/actions/webhook.action.ts` | Create | `WebhookActionHandler`, strict URL/host allowlist, timeout (`AbortController`), bounded retries with backoff, rate limit, injectable `fetchFn`. |
| `src/actions/keystroke.action.ts` | Create | `KeystrokeActionHandler`, strict key allowlist, rate limit, injectable `KeystrokeSender`, zero shell string interpolation. |
| `src/actions/obs.action.ts` | Create | `ObsActionHandler`, scene/source allowlist, injectable `ObsClient`, reconnect backoff resilience, timeout guard. |
| `src/actions/chatbot.action.ts` | Create | `ChatbotActionHandler`, command/template allowlist, per-user/global rate limit, word-blacklist check, injectable `ChatReplySender`. |
| `src/actions/song-queue.action.ts` | Create | `SongQueueActionHandler`, local JSON persistence across restarts, duplicate-track protection, queue size cap, `enqueue`/`next`/`list`/`remove`/`clear`. |
| `src/config/load-config.ts` | Edit (Minimal) | Add validated `integrations` allowlist & limits config while preserving all existing config keys and defaults (`false` for all feature flags). |
| `AI_NOTES.md` | Update | Issue #04 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for allowlist, persistence, or OS keystroke constraints if needed. |

---

## 4. Architecture & Guardrails

```mermaid
flowchart LR
  Job["ActionJob (from ActionQueue)"] --> Gate["Feature Flag + Allowlist Gate (DEC-009)"]
  Gate --> WH["webhook.action.ts (webhook_post)"]
  Gate --> KS["keystroke.action.ts (keystroke_send)"]
  Gate --> OBS["obs.action.ts (obs_action)"]
  Gate --> BOT["chatbot.action.ts (chat_reply)"]
  Gate --> SONG["song-queue.action.ts (song_enqueue)"]
  SONG --> File["Local JSON Storage (./data/song-queue.json)"]
```

Every handler **must**:
1. Return a clean no-op result (`{ executed: false, reason: "feature_disabled" }`) when its feature flag is `false` (default).
2. Enforce strict allowlists before performing any side effect.
3. Enforce bounded timeouts, bounded retries/backoff, and per-event/per-user rate limits.
4. Never throw uncaught errors that stall `ActionQueue` or crash the `127.0.0.1` daemon.

---

## 5. Technical Specifications

### 5.1 Config Extension (`src/config/load-config.ts`)
Preserve existing `AppConfig` and `FeatureFlagsConfig` (all flags default to `false`). Add an optional/defaulted `integrations` section parsed from `[integrations]` in TOML:
```ts
export interface IntegrationsConfig {
  webhookAllowedHosts: string[];
  webhookTimeoutMs: number;
  webhookMaxRetries: number;
  keystrokeAllowedKeys: string[];
  keystrokeRateLimitMs: number;
  obsWsUrl: string;
  obsAllowedScenes: string[];
  obsAllowedSources: string[];
  obsTimeoutMs: number;
  chatbotAllowedCommands: string[];
  chatbotRateLimitMs: number;
  songQueueFile: string;
  songQueueMaxSize: number;
}
```
Validation rules:
- All arrays default to `[]` (fail-closed: even if a flag is toggled on, nothing executes until allowlist entries are explicitly provided).
- Normalize `webhookAllowedHosts` to lowercase hostnames/origins; reject empty or malformed URLs.
- Enforce `webhookTimeoutMs >= 100` (default `5000`), `webhookMaxRetries` integer in `0..5` (default `2`).
- Enforce `obsWsUrl` starts with `ws://` or `wss://` (default `ws://127.0.0.1:4455`).
- Enforce `songQueueMaxSize >= 1` (default `50`), default `songQueueFile = "./data/song-queue.json"`.

### 5.2 Webhook Action (`src/actions/webhook.action.ts`)
- `actionType === "webhook_post"`
- Disabled by default (`enabled = false`).
- Parse URL with `new URL(url)`. Accept only `http:`/`https:` and hostname (or host) matching `allowedHosts` (exact match, case-insensitive). Reject all others with `{ executed: false, reason: "url_not_allowlisted" }`.
- Rate limit per target host/rule (`minIntervalMs`).
- Timeout via `AbortController` (`timeoutMs`).
- Bounded retry (`maxRetries`) on network error or `5xx` with exponential backoff (`baseBackoffMs * 2 ** (attempt - 1)`). Do **not** retry `4xx`.
- Never log raw Authorization/secret headers.
- Injectable `fetchFn` (default `globalThis.fetch`) for offline smoke/unit checks.

### 5.3 Keystroke Action (`src/actions/keystroke.action.ts`)
- `actionType === "keystroke_send"`
- Disabled by default (`enabled = false`).
- Strict allowlist on normalized key names (e.g., `F1`–`F12`, `Space`, `Enter`, `a`–`z`, `0`–`9`; empty allowlist blocks everything).
- Reject keys containing whitespace/control characters or not in `allowedKeys`.
- Enforce rate limit (`minIntervalMs`).
- Zero shell string interpolation — default Windows sender uses `execFile` with env-var argument passing; macOS/Linux fallback uses `execFile` only when explicitly available.
- Injectable `KeystrokeSender` interface for safe offline verification.

### 5.4 OBS WebSocket Action (`src/actions/obs.action.ts`)
- `actionType === "obs_action"`
- Disabled by default (`enabled = false`).
- Supported commands: `"set_scene"`, `"set_source_visible"`.
- Strict allowlists: `allowedScenes` for `set_scene`, `allowedSources` for `set_source_visible`.
- Injectable `ObsClient` interface (`isConnected()`, `connect()`, `setScene(sceneName)`, `setSourceVisible(sourceName, visible)`).
- Bounded timeout guard and exponential reconnect backoff tracking (`lastError`, `reconnectAttempts`) so an offline OBS instance returns `{ executed: false, reason: "obs_unavailable" }` immediately without stalling `ActionQueue`.

### 5.5 Chatbot Action (`src/actions/chatbot.action.ts`)
- `actionType === "chat_reply"`
- Disabled by default (`enabled = false`).
- Optional `allowedCommands` allowlist (e.g., `["!discord", "!goal", "!song"]`).
- Basic message length cap (default `200` chars) and word-blacklist check (`drop` mode).
- Per-user and global rate limit using injectable `now: () => number`.
- Injectable `ChatReplySender` interface (`sendReply(message, context)`).

### 5.6 Persistent Song Queue (`src/actions/song-queue.action.ts`)
- `actionType === "song_enqueue"`
- Disabled by default (`enabled = false`).
- Local JSON file persistence (`storageFile`, e.g., `./data/song-queue.json`), creating parent directory automatically.
- **Duplicate-track protection:** Normalize track identity (`title.trim().toLowerCase()` + optional `artist`/`trackId`); reject duplicates already queued with `{ executed: false, reason: "duplicate_track" }`.
- Queue capacity cap (`maxSize`, default `50`); reject when full with `{ executed: false, reason: "queue_full" }`.
- Atomic write (`writeFileSync` to `.tmp` then `renameSync`) so partial writes do not corrupt the queue file.
- Handle missing/corrupted JSON file gracefully (warn + start with empty queue instead of crashing).
- Expose `list()`, `next()`, `remove(id)`, `clear()`, and `reload()` so state persists across new `SongQueueActionHandler` instances (restarts).

---

## 6. Security & Reliability Guardrails

- **Fail-Closed Defaults (`DEC-009`):** All 5 feature flags default to `false` and all allowlists default to `[]`.
- **No SSRF / Arbitrary Webhook Targets:** Exact host matching against `webhookAllowedHosts` (case-insensitive).
- **No Command Injection:** Never concatenate user input into shell commands.
- **Queue Non-Blocking:** Every handler catches operational errors (timeout, disconnect, bad payload, disk error) and returns a structured result instead of hanging `ActionQueue`.
- **No Shared Entrypoint Mutation:** Leave `src/index.ts` and `src/engine/action-queue.ts` untouched.

---

## 7. Verification Checklist & Acceptance Criteria

Run and report exact output for:
1. `npm run typecheck` (expected: exit `0`, zero errors)
2. `npm run build` (expected: exit `0`)
3. `npx tsx --test tests/*.test.ts` (confirm all existing Issue #02 tests still pass)
4. Local smoke check verifying:
   - Disabled-by-default no-op for all 5 handlers (`feature_disabled`).
   - `webhook_post`: allowlist rejection, timeout abort, bounded retry on `500`, no retry on `400`.
   - `keystroke_send`: allowlist rejection & rate limit.
   - `obs_action`: scene/source allowlist & offline disconnect resilience (returns cleanly, no hang).
   - `chat_reply`: allowlist, blacklist drop, and rate limit.
   - `song_enqueue`: persistence across new instance restart, duplicate-track rejection, and `maxSize` enforcement (using a temp file cleaned up afterward).

---

## 8. Required Report Back & Update Protocol

1. Concise summary of created/modified files.
2. Exact verification command outputs (pass/fail + any warnings).
3. Update [`AI_NOTES.md`](../AI_NOTES.md): change Issue #04 status to `Verified` or `In Review`, append date, actor, commands run, and summary notes.
4. Append a numbered `DEC-###` entry in [`docs/DECISIONS.md`](../docs/DECISIONS.md) for any allowlist, persistence, or OS keystroke constraints.

# Issue #02 — Rule Engine, Cooldowns & FIFO Action Queue (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-005`, `DEC-006`, `DEC-011`, `DEC-012`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS APIs, zero external test/queue services)

> **Prerequisite Notes:**
> 1. `docs/challenge-specification.md` is referenced in `CLAUDE.md` and the handoff authority order, but is not yet present in this repository. Use the canonical `LiveEvent` from [`src/connectors/event-source.ts`](../src/connectors/event-source.ts) and the `RuleDefinition` / `ActionJob` contracts defined below as the working baseline. Reconcile any future differences via a new `DEC-###` entry in `docs/DECISIONS.md`.
> 2. `package.json` currently has **no `"test"` script** and is outside the strict file ownership list below. Either run tests directly via `npx tsx --test tests/*.test.ts` (using Node v22's built-in `node:test` + `node:assert/strict`) or ask the Orchestrator for approval to add `"test": "tsx --test tests/*.test.ts"` to `package.json` (and note any change in `AI_NOTES.md`).

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-005`, `DEC-006`, plus `DEC-011`/`DEC-012`)
4. [`issues/issue-02-rule-engine-action-queue.md`](./issue-02-rule-engine-action-queue.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Implement deterministic `IF (Trigger) -> THEN (Action)` rule evaluation, `eventId` deduplication, persistent/in-memory per-rule and per-user cooldowns, gift streak/threshold handling (`DEC-005`), and a serialized priority FIFO `ActionQueue` (`DEC-006`) backed by isolated unit tests (`DEC-011`).

### Out of Scope (Do Not Implement in Issue #02)
- Wiring `rule-engine.ts` or `action-queue.ts` into `src/index.ts`, `http-server.ts`, or `ws-hub.ts` (keep those untouched; integration happens when orchestrated or in Issue #03).
- Audio playback, OS/local TTS adapters, word blacklist, and overlay updates (Issue #03).
- Webhooks, keystroke automation, OBS WebSocket, chatbot replies, song queue (Issue #04).
- Any raw TikTok LIVE SDK types or network calls (Issue #05).

---

## 3. Scoped File Ownership

Do not create or edit files outside the list below:

| File | Action | Responsibility & Key Exports |
| :--- | :--- | :--- |
| `src/engine/rule-engine.ts` | Create | `RuleEngine`, `RuleDefinition`, `ActionJob`, `ActionPriority`, `RuleEvaluationResult`, `evaluate(event)` with dedupe, `DEC-005` gift streak logic, and `DEC-006` cooldown enforcement. |
| `src/engine/action-queue.ts` | Create | `ActionQueue`, `ActionHandler`, `QueueStats`, priority-tiered FIFO serialization, `enqueue()`, `pause()`, `resume()`, `clear()`, bounded overflow & error isolation. |
| `src/storage/sqlite.db.ts` | Edit (Minimal) | Add **only** cooldown helpers (`getCooldown`, `setCooldown`, `deleteCooldown`, `pruneExpiredCooldowns`) and session counter helpers (`getSessionCounters`). Do not alter existing table schemas or unrelated methods. |
| `tests/rule-engine.test.ts` | Create | Isolated unit tests for matching, `eventId` dedupe, gift streaks (`repeatEnd`), coin thresholds, cooldown expiry, per-user vs global cooldowns, malformed payloads. |
| `tests/action-queue.test.ts` | Create | Isolated unit tests for FIFO ordering, priority preemption, `pause()`/`resume()`, `clear()`, overflow handling, burst load, and error isolation (no deadlock). |
| `AI_NOTES.md` | Update | Issue #02 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` **only if** adjusting priority, cooldown, overflow, or test runner behavior. |

---

## 4. Architecture & Data Flow

```mermaid
flowchart LR
  Event["Canonical LiveEvent"] --> Engine["RuleEngine"]
  Engine --> Dedupe["eventId Deduplicator"]
  Engine --> Streak["Gift Streak / Threshold Check (DEC-005)"]
  Engine --> Cooldown["Cooldown Store (SQLite / Memory)"]
  Engine -->|"ActionJob[]"| Queue["Priority FIFO ActionQueue (DEC-006)"]
  Queue --> Handler["Registered ActionHandler"]
  Cooldown -.-> DB["SqliteStore (cooldowns)"]
```

---

## 5. Technical Specifications

### 5.1 Canonical Types (`src/engine/rule-engine.ts`)
Consume **only** `LiveEvent` / `LiveEventType` from `../connectors/event-source.js`. Never import TikTok SDK types.

```ts
export type ActionPriority = "critical" | "high" | "normal" | "low";

export interface RuleTrigger {
  type: LiveEventType;
  /** Gift-only: trigger only when streak finishes (`repeatEnd === true`). */
  onStreakEnd?: boolean;
  /** Gift-only: match specific gift ID (e.g., "5655") or case-insensitive giftName. */
  giftId?: string;
  giftName?: string;
  /** Gift-only: minimum total diamonds (`diamondCount * repeatCount`). */
  minDiamonds?: number;
  /** Like-only: minimum `likeCount` in the event payload. */
  minLikes?: number;
  /** Chat-only: case-insensitive substring or prefix match on `comment`. */
  commentIncludes?: string;
  commentStartsWith?: string;
  /** Optional regex source (validated safely, never throws on bad config). */
  commentRegex?: string;
}

export interface RuleCooldownConfig {
  /** Global cooldown duration in milliseconds for this rule. */
  globalMs?: number;
  /** Per-user cooldown duration in milliseconds for this rule + userId. */
  perUserMs?: number;
}

export interface RuleActionTemplate {
  actionType: string; // e.g. "alert_show", "sound_play", "tts_speak", "goal_update"
  priority?: ActionPriority;
  params?: Record<string, unknown>;
}

export interface RuleDefinition {
  id: string;
  name: string;
  enabled: boolean;
  trigger: RuleTrigger;
  cooldown?: RuleCooldownConfig;
  actions: RuleActionTemplate[];
}

export interface ActionJob {
  jobId: string;
  ruleId: string;
  eventId: string;
  sessionId: string;
  actionType: string;
  priority: ActionPriority;
  enqueuedAt: number; // epoch ms
  userId?: string;
  payload: Record<string, unknown>;
}

export interface ProgressUpdate {
  eventId: string;
  type: "gift_streak_progress" | "like_progress";
  userId?: string;
  data: Record<string, unknown>;
}

export interface RuleEvaluationResult {
  eventId: string;
  duplicate: boolean;
  skippedReason?: "invalid_event" | "duplicate_event_id";
  jobs: ActionJob[];
  progressUpdates: ProgressUpdate[];
  suppressedByCooldown: Array<{ ruleId: string; key: string; expiresAt: number }>;
}
```

### 5.2 Rule Evaluation Semantics (`RuleEngine`)
1. **Defensive Payload Validation:**
   - Guard against malformed/missing fields (`event === null/undefined`, missing `eventId`, non-object `payload`, `NaN`/negative numbers).
   - Never throw on malformed runtime events; return `{ duplicate: false, skippedReason: "invalid_event", jobs: [], progressUpdates: [], suppressedByCooldown: [] }`.
2. **Idempotent `eventId` Deduplication:**
   - Track seen `eventId` values in a **bounded** in-memory structure (e.g., `Set` + insertion-order queue or LRU map with configurable `maxSeenEventIds`, default `10_000`) so memory cannot grow unbounded during long streams.
   - If `event.eventId` was already processed, return immediately with `{ duplicate: true, skippedReason: "duplicate_event_id", ... }` and **do not** emit duplicate `ActionJob`s or refresh cooldowns.
3. **Gift Streak & Coin Threshold Logic (`DEC-005`):**
   - For `event.type === "gift"`:
     - Extract `diamondCount` (default `0`), `repeatCount` (default `1`), `repeatEnd` (default `true` only when strictly omitted? **Be explicit**: treat `repeatEnd === false` as mid-streak; treat `repeatEnd === true` as streak ended; if undefined, default to `true` only for non-streakable gifts and document the assumption).
     - Compute `totalDiamonds = Math.max(0, diamondCount) * Math.max(1, repeatCount)` (guard against `NaN`/`Infinity`).
     - When `repeatEnd === false`:
       - Emit a `progressUpdate` (`type: "gift_streak_progress"`) for live UI tracking.
       - Skip rules where `trigger.onStreakEnd !== false` (default: gift rules with `minDiamonds` or `onStreakEnd: true` wait for `repeatEnd: true`).
       - Only trigger a rule on `repeatEnd: false` if it explicitly sets `onStreakEnd: false`.
     - When `repeatEnd === true`:
       - Evaluate `giftId`, `giftName` (case-insensitive), and `minDiamonds` against `totalDiamonds`.
4. **Cooldown Keys & Enforcement (`DEC-006`):**
   - Accept an injectable `now: () => number` clock (default `() => Date.now()`) for deterministic unit tests.
   - Accept an optional `CooldownStore` interface (`getCooldown(key)`, `setCooldown(key, expiresAtMs)`) implemented by `SqliteStore` (and an in-memory fallback if omitted).
   - Key formats (deterministic & collision-free):
     - Global rule key: `rule:${rule.id}`
     - Per-user rule key: `rule:${rule.id}:user:${event.user.userId}` (only applied when `event.user?.userId` is non-empty)
   - Check cooldown **before** mutating any cooldown expiry:
     - If either the global key or per-user key is active (`expiresAt > now()`), suppress the rule and record `{ ruleId, key, expiresAt }` in `suppressedByCooldown`.
     - Only when the rule actually fires (produces >= 1 action job), write the new expiry timestamp(s) (`now() + durationMs`).
5. **Deterministic Ordering:**
   - Evaluate enabled rules in declaration order and emit `ActionJob`s in rule order -> action order.
   - Provide `setRules(rules)` and `resetDedupe()` helpers for clean test isolation and future hot-reload.

### 5.3 Priority FIFO Action Queue (`src/engine/action-queue.ts`)
- **Priority Tiers (descending rank):** `critical` (0) > `high` (1) > `normal` (2) > `low` (3).
- **FIFO Within Same Priority:** Use monotonic sequence numbers (or per-priority FIFO buckets) so jobs with equal priority always execute strictly in enqueue order.
- **Serialization Guarantee:** At most **one** `ActionJob` executes at any instant (`concurrency = 1`), preventing overlapping audio/TTS actions (`DEC-006`).
- **Required Public API:**
  - `enqueue(job: ActionJob): boolean` — returns `false` if rejected by overflow policy.
  - `pause(): void` — halts starting the next queued job (in-flight job finishes naturally).
  - `resume(): void` — resumes draining queued jobs immediately if idle and non-empty.
  - `clear(): number` — drops all **pending** queued jobs and returns the count cleared (does not deadlock an in-flight job).
  - `drain(): Promise<void>` — resolves once the queue is empty and no job is currently executing (essential for deterministic tests).
  - `getStats(): QueueStats` — `{ pending, inFlight, completed, failed, dropped, paused, byPriority }`.
- **Bounded Overflow Policy:**
  - Configurable `maxSize` (default `500`) and `overflowPolicy`: `"drop_newest"` (default) or `"drop_oldest_low"`.
  - Track dropped count in `QueueStats.dropped` and call optional `onDrop(job, reason)` hook.
- **Error Isolation (Zero Deadlock):**
  - Wrap each handler execution in `try / catch` and ensure the drain loop advances inside `finally`.
  - Support optional `jobTimeoutMs` (default `0` / disabled, or configurable) so a hung test/action cannot stall the queue forever if configured.
  - Invoke optional `onError(error, job)` callback on failure; increment `QueueStats.failed`.

### 5.4 SQLite Helper Additions (`src/storage/sqlite.db.ts`)
Keep changes minimal — **do not** modify existing DDL or existing method signatures:
- `getCooldown(key: string): number | null` — returns `expires_at` parsed as epoch ms (`Number(row.expires_at)` or `Date.parse(row.expires_at)`), or `null` if absent.
  - Store ISO-8601 consistently in `expires_at` and `updated_at` (matching existing schema comments/conventions in `src/storage/sqlite.db.ts`).
- `setCooldown(key: string, expiresAtMs: number): void` — `INSERT ... ON CONFLICT(cooldown_key) DO UPDATE`.
- `deleteCooldown(key: string): boolean` — removes a specific key.
- `pruneExpiredCooldowns(nowMs?: number): number` — deletes rows where `expires_at <= nowIso` and returns deleted count.
- `getSessionCounters(sessionId: string): { events: number; likes: number; follows: number; shares: number; diamonds: number }` — derives deterministic session totals from `events_log` (`repeatEnd !== false` for diamonds, consistent with `WsHub`).
- *(Test convenience only if useful)*: keep `SqliteStore(":memory:")` working cleanly for `DEC-011` isolated tests.

---

## 6. Test Matrix (`DEC-011` Isolated Tests)

Every test case in `tests/rule-engine.test.ts` and `tests/action-queue.test.ts` must reset state in `beforeEach` (fresh `new SqliteStore(":memory:")` or temp DB path cleaned up in `afterEach`, fresh `RuleEngine`, fresh `ActionQueue`). Zero network calls.

### `tests/rule-engine.test.ts`
1. **Basic matching:** `chat` (`commentIncludes`, `commentStartsWith`), `like` (`minLikes`), `follow`, `share`, disabled rule ignored.
2. **Duplicate `eventId`:** Submitting the same `eventId` twice emits jobs only once and returns `duplicate: true` on the second call.
3. **Dedupe eviction bound:** Exceeding `maxSeenEventIds` evicts oldest IDs without throwing.
4. **Gift streak (`DEC-005`):**
   - `repeatEnd: false` emits `gift_streak_progress` update and does **not** fire `onStreakEnd: true` (or default coin-threshold) rule.
   - `repeatEnd: true` with `diamondCount * repeatCount >= minDiamonds` fires the rule once.
   - `repeatEnd: true` below `minDiamonds` does **not** fire the rule.
   - Explicit `onStreakEnd: false` rule fires on `repeatEnd: false`.
5. **Cooldowns (`DEC-006`) with SQLite store + fake clock:**
   - Global cooldown blocks second event from a *different* user until expiry.
   - Per-user cooldown blocks second event from the *same* user, allows a *different* user.
   - Advancing fake clock past `expiresAt` allows the rule to fire again.
   - `pruneExpiredCooldowns()` deletes expired rows and preserves active ones.
   - Suppressed rule does **not** extend existing cooldown expiry.
6. **Malformed payloads:** Missing `eventId`, non-object `payload`, `NaN`/`negative` `diamondCount` or `repeatCount`, invalid `commentRegex` handled safely without throwing.
7. **Session counters:** `getSessionCounters(sessionId)` counts `events`, `likes`, `follows`, `shares`, and finalized `diamonds` accurately.

### `tests/action-queue.test.ts`
1. **Strict FIFO serialization:** Equal-priority async jobs with varying durations execute strictly one-at-a-time in enqueue order (`maxConcurrency === 1`).
2. **Priority ordering:** `critical` runs before `high`, `high` before `normal`, `normal` before `low`, while preserving FIFO within each tier.
3. **Burst load:** Enqueueing e.g. 50 rapid jobs completes every job with zero drops under default `maxSize` and zero overlap.
4. **Overflow policy:** Exceeding `maxSize` drops per `overflowPolicy` (`drop_newest` and `drop_oldest_low`), increments `stats.dropped`, and triggers `onDrop`.
5. **`pause()` / `resume()`:** Jobs enqueued while paused do not start until `resume()` is called; in-flight job completes cleanly.
6. **`clear()`:** Clears pending jobs, returns cleared count, leaves queue usable for future enqueues.
7. **Error isolation (no deadlock):** A handler throwing synchronously or returning a rejected promise triggers `onError`, increments `stats.failed`, and subsequent jobs still execute normally.
8. **Timeout guard:** A hung job with `jobTimeoutMs` configured fails cleanly via timeout and does not deadlock the queue.

---

## 7. Edge Cases & Security Guardrails

- **No ReDoS / crashing regex:** Validate `commentRegex` inside `try / catch` when compiling; log warning and skip invalid patterns.
- **No silent cooldown leakage across rules:** Cooldown keys must always be prefixed by `rule:${rule.id}`.
- **No unbounded memory growth:** Cap `maxSeenEventIds` in `RuleEngine` and `maxSize` in `ActionQueue`.
- **Decoupled core:** Neither `rule-engine.ts` nor `action-queue.ts` may import `ws`, `http`, `tiktok-live.adapter.ts`, or any external TikTok SDK.
- **No shared DB mutation in tests:** Always use isolated `:memory:` or temp SQLite file per test case.

---

## 8. Verification Checklist & Acceptance Criteria

Run and report the exact output for every command below:

1. **Typecheck:**
   ```bash
   npm run typecheck
   ```
   Expected: exit code `0`, zero TypeScript errors.
2. **Build:**
   ```bash
   npm run build
   ```
   Expected: exit code `0`, clean output in `dist/`.
3. **Unit Tests:**
   ```bash
   npx tsx --test tests/*.test.ts
   ```
   *(Or `npm test` if the Orchestrator approves adding the `"test"` script to `package.json`.)*
   Expected: exit code `0`, all cases in `tests/rule-engine.test.ts` and `tests/action-queue.test.ts` pass covering bursts, gift streaks, cooldown expiry, duplicate `eventId`, and malformed payloads.

---

## 9. Required Report Back & Update Protocol

1. Concise summary of created/modified files.
2. Exact verification command outputs (pass/fail + any warnings).
3. Update [`AI_NOTES.md`](../AI_NOTES.md): change Issue #02 status to `Verified` or `In Review`, append date, actor, commands run, and summary notes.
4. Append a numbered `DEC-###` entry in [`docs/DECISIONS.md`](../docs/DECISIONS.md) **only if** you adjusted priority tiers, cooldown semantics, overflow policy, or test runner config.

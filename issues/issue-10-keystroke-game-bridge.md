# Issue #10 — Keystroke Simulation & Game Bridge Adapter (`weareTik` v0.3)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-014`, `DEC-017`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS / zero game-specific SDKs in core)

> **Baseline Context (Building on Issue #04):**
> A fail-closed baseline `src/actions/keystroke.action.ts` already exists from Issue #04 (`DEC-014`). Issue #10 extends it with `KeystrokeDriver` (`tap`/`hold`), hold-duration clamping, `max_actions_per_minute` sliding-window rate limiting, `undefined`-safe timestamps, and `executeKeystrokeAction(job, deps)`, while adding the new `src/actions/game-bridge.action.ts` adapter (`minecraft`, `gta5`, `roblox`, `custom`) and dedicated test suites.

---

## 1. Reference Sources & Authority Order
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`docs/challenge-specification.md`](../docs/challenge-specification.md) *(Section 3: Game Integrations, Section 4: Non-Goals & Security Boundaries)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-014`, `DEC-017`)
4. [`issues/issue-10-keystroke-game-bridge.md`](./issue-10-keystroke-game-bridge.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Scoped File Ownership (Do Not Edit Outside Scope)
| File | Action | Responsibility |
| :--- | :--- | :--- |
| `src/actions/keystroke.action.ts` | Harden | Add `KeystrokeDriver` (`tap(key)`, `hold(key, durationMs)`), hold-duration clamping (`maxHoldMs`), `maxActionsPerMinute` window limiter, `undefined`-safe cooldown timestamp, `executeKeystrokeAction(job, deps)`. Preserve existing `KeystrokeSender` compatibility. |
| `src/actions/game-bridge.action.ts` | Create | `GameBridgeActionHandler` & `executeGameBridgeAction(job, deps)` for `minecraft`, `gta5`, `roblox`, `custom` targets over local HTTP/webhook relay (`relay_url`) with allowlist, `AbortController` timeout, bounded `5xx`/network retries with jitter, correlation metadata, and `maxActionsPerMinute`. |
| `src/config/load-config.ts` | Edit (Minimal) | Add `features.gameBridgeEnabled` (default `false`) and `integrations.gameBridge` (`target`, `relayUrl`, `allowedHosts`, `timeoutMs`, `keyAllowlist`, `maxActionsPerMinute`, `maxHoldMs`) with strict validation when enabled. |
| `tests/keystroke.action.test.ts` | Create | Disabled no-op, allowlist rejection, hold-duration clamping, per-event cooldown + `maxActionsPerMinute` throttling, mocked driver error recovery. |
| `tests/game-bridge.action.test.ts` | Create | Disabled no-op, URL/scheme/host validation, target payload formatting, timeout abort, `5xx` retry vs `4xx` no-retry, rate limiting, and local mock HTTP relay delivery on `127.0.0.1`. |
| `AI_NOTES.md` | Update | Issue #10 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for OS keystroke driver / game-relay contract. |

---

## 3. Technical Requirements & Contracts

### 3.1 Feature Flags & Default-Off Posture (`DEC-009`)
- `[features].keystroke` / `keystrokes_enabled` defaults to `false`.
- `[features].game_bridge` / `game_bridge_enabled` defaults to `false`.
- Disabled handlers return `{ executed: false, reason: "feature_disabled" }` with zero OS input, socket, or network calls.

### 3.2 Keystroke Action (`src/actions/keystroke.action.ts`)
- Export `KeystrokeDriver`:
  ```ts
  export interface KeystrokeDriver {
    tap(key: string): Promise<void>;
    hold(key: string, durationMs: number): Promise<void>;
  }
  ```
- Keep `KeystrokeSender` backward-compatible (adapt internally to `tap` if passed).
- Enforce:
  - Strict `allowedKeys` allowlist & alphanumeric key regex (`^[A-Za-z0-9]{1,12}$`).
  - `holdDurationMs` clamped to `[10, maxHoldMs]` (default `maxHoldMs = 2000`) so stuck keys cannot occur.
  - Per-event cooldown (`rateLimitMs`) **and** sliding-window `maxActionsPerMinute` cap (default `30`).
  - `lastSentMs: number | undefined` so low fake clocks never false-trigger rate limits.
  - Error recovery in `try / catch` returning `{ executed: false, key, reason: "sender_error" }`.

### 3.3 Game Bridge Adapter (`src/actions/game-bridge.action.ts`)
- Supported targets: `"minecraft" | "gta5" | "roblox" | "custom"`.
- Target-specific payload mappers format normalized command envelopes cleanly without external game SDKs.
- Validate `relayUrl` protocol (`http:` / `https:` only) and host against `allowedHosts` (default `["127.0.0.1", "localhost"]`).
- Include correlation metadata in body and headers: `jobId`, `ruleId`, `target`, `eventId`.
- Enforce `AbortController` timeout (`timeoutMs`, default `3000`), bounded retries on transient `5xx`/network errors with jitter (never retry `4xx`), and sliding-window `maxActionsPerMinute` cap.
- Never log sensitive headers or tokens.

### 3.4 Config Validation (`src/config/load-config.ts`)
Add `integrations.gameBridge`:
- `target`: `"minecraft" | "gta5" | "roblox" | "custom"` (default `"custom"`).
- `relayUrl`: default `"http://127.0.0.1:4567/relay"`.
- `allowedHosts`: default `["127.0.0.1", "localhost"]`.
- `timeoutMs`: `>= 100` (default `3000`).
- `maxActionsPerMinute`: integer `>= 1` (default `30`).
- `keystrokeMaxHoldMs`: integer in `50..5000` (default `2000`).
- `keystrokeMaxActionsPerMinute`: integer `>= 1` (default `30`).
- Reject unsafe URL schemes (`file:`, `gopher:`, etc.) when `gameBridgeEnabled = true`.

---

## 4. Verification Checklist & Acceptance Criteria
- [ ] Disabled `keystroke_send` and `game_bridge_action` jobs no-op cleanly with zero OS input or network attempts.
- [ ] Non-allowlisted keys and disallowed relay URLs fail fast without stalling `ActionQueue`.
- [ ] Rate limits cap burst executions to `max_actions_per_minute` and hold durations are clamped safely.
- [ ] Local mock HTTP relay on `127.0.0.1` receives formatted payloads with `jobId`/`ruleId`/`target`/`eventId`.
- [ ] `npm run typecheck`, `npm run build`, and `npm test` pass with zero errors.
- [ ] Update [`AI_NOTES.md`](../AI_NOTES.md) (Issue #10 → `Verified`) and append `DEC-###` in [`docs/DECISIONS.md`](../docs/DECISIONS.md).

# Issue #11 — Voicemod, Streamer.bot & Stream Deck Bridge Adapters (`weareTik` v0.3)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-017`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS APIs, local-first `127.0.0.1`)

---

## 1. Reference Sources & Authority Order
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`docs/challenge-specification.md`](../docs/challenge-specification.md) *(Section 3: Voice Effects & Automation Bridges, Section 4: Non-Goals & Security Boundaries)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-011`, `DEC-017`)
4. [`issues/issue-11-voicemod-automation-bridges.md`](./issue-11-voicemod-automation-bridges.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Scoped File Ownership (Do Not Edit Outside Scope)
| File | Action | Responsibility |
| :--- | :--- | :--- |
| `src/actions/voicemod.action.ts` | Create | `VoicemodActionHandler` & `executeVoicemodAction(job, deps)` for `voicemod_action` with `AbortController` timeout, voice activation, timed revert with timer replacement, and offline error isolation. |
| `src/integrations/streamer-bot.bridge.ts` | Create | `StreamerBotBridge` with injectable WebSocket client, `action_allowlist`, correlation IDs (`jobId`, `ruleId`), bounded reconnect/backoff, ack timeout, and clean `stop()`. |
| `src/integrations/stream-deck.bridge.ts` | Create | `StreamDeckBridge` supporting `bridge_mode` (`"ws_hub"` or `"webhook"`), `rate_limit_per_sec` throttling, and `allow_lan_bind = false` enforcement. |
| `src/config/load-config.ts` | Edit (Minimal) | Validate `features.voicemodEnabled`, `features.streamerBotEnabled`, `features.streamDeckEnabled` (all default `false`) and `integrations.voicemod`, `integrations.streamerBot`, `integrations.streamDeck`. |
| `src/server/ws-hub.ts` | Edit (Minimal) | Add opt-in `broadcastBridgeEvent(channel, data)` emitting `"bridge:stream_deck"` envelope without altering overlay snapshot replay behavior. |
| `tests/voicemod.action.test.ts` | Create | Disabled no-op, voice switch + timed revert, timer replacement on burst, timeout abort, offline-bridge error isolation. |
| `tests/automation-bridges.test.ts` | Create | Disabled no-op for both bridges, Streamer.bot allowlist rejection & reconnect, Stream Deck `rate_limit_per_sec` throttling, `allow_lan_bind = false` enforcement, `WsHub` scoped broadcast. |
| `AI_NOTES.md` | Update | Issue #11 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for bridge protocol or LAN-bind security review notes. |

---

## 3. Technical Requirements & Contracts

1. **Default-Off Feature Flags (`DEC-009`):**
   - `[features].voicemod`, `[features].streamer_bot`, and `[features].stream_deck` all default to `false`.
   - Disabled adapters no-op cleanly (`{ executed: false, reason: "feature_disabled" }`) without opening sockets, binding ports, or throwing errors.
2. **Voicemod (`src/actions/voicemod.action.ts`):**
   - Communicate with local `bridge_url` (default `http://127.0.0.1:59129`) via native `fetch` + `AbortController` (`timeout_ms`).
   - Support `voice_id` validation (`^[a-zA-Z0-9._-]{1,64}$`), optional timed revert (`duration_ms` → `default_voice_id`), and cancel prior revert timers whenever a newer `voicemod_action` supersedes the active voice.
   - Provide `dispose()` to clear any active revert timer cleanly on shutdown.
   - Handle offline/unreachable bridge cleanly without deadlocking `ActionQueue`.
3. **Streamer.bot Bridge (`src/integrations/streamer-bot.bridge.ts`):**
   - Connect to `ws_url` (default `ws://127.0.0.1:8081`) via injectable `StreamerBotSocket` interface so unit tests run 100% offline.
   - Enforce `action_allowlist` before dispatching action requests.
   - Attach correlation IDs (`jobId`, `ruleId`), apply `timeout_ms` on pending acks, bounded exponential reconnect/backoff on drop, and clean `stop()`.
4. **Stream Deck Bridge (`src/integrations/stream-deck.bridge.ts`):**
   - Modes: `"ws_hub"` (broadcasts via `WsHub.broadcastBridgeEvent`) or `"webhook"` (HTTP POST via `fetchFn` + `AbortController`).
   - Enforce `rate_limit_per_sec` sliding-window throttling.
   - Keep `allow_lan_bind = false` by default; reject non-loopback webhook targets unless `allow_lan_bind = true` is explicitly configured.
5. **Config Validation (`src/config/load-config.ts`):**
   - Reject unsafe URL schemes (`file:`, `gopher:`, `ftp:`, etc.) and invalid timeout/rate-limit bounds when the corresponding feature flag is enabled.
   - Zero secret/token logging; `$0 / Rp0` default.

---

## 4. Verification Checklist & Acceptance Criteria
- [ ] Disabled `voicemod`, `streamer_bot`, and `stream_deck` integrations no-op cleanly with zero network/socket attempts.
- [ ] Voicemod offline states, Streamer.bot disconnects, and rate-limited Stream Deck triggers fail gracefully without stalling `ActionQueue`.
- [ ] `action_allowlist` and `allow_lan_bind = false` defaults are strictly enforced.
- [ ] `npm run typecheck`, `npm run build`, and `npm test` pass with zero errors.
- [ ] Update [`AI_NOTES.md`](../AI_NOTES.md) (Issue #11 → `Verified`) and append `DEC-###` in [`docs/DECISIONS.md`](../docs/DECISIONS.md).

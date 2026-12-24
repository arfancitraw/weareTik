# Release Notes: `weareTik` v0.3.0-local (Full Parity)

**Release Date:** 2026-12-24  
**Baseline Scope:** Issues `#01`–`#11` (P0 Core + P1 Integrations & Bridges)  
**Default Posture:** Local-first (`127.0.0.1`), zero paid SaaS dependencies (`$0 / Rp0`), all P1 feature flags disabled by default.

## Highlights
`weareTik` v0.3.0-local completes the full TikFinity-lite feature parity roadmap on top of the verified `v0.1.0-local` daemon. Streamers can now run deterministic offline replay tests, serve self-contained OBS/TikTok LIVE Studio browser overlays, manage versioned presets, and optionally enable modular webhooks, OBS WebSocket controls, community tools, game relays, and voice/automation bridges without coupling external failures to `ActionQueue`.

## What's Included

### P0 — Core Runtime & Browser Source (Verified Baseline)
- **Event Ingestion & Replay:** Canonical `LiveEvent` normalization over `EventSource` adapters (`tiktok-live.adapter.ts`, `ReplayAdapter`, `POST /api/simulate`) with reconnect/backoff and JSONL fixture support (`scripts/verify-local.ts`).
- **Rule Engine & Action Queue:** Deterministic `IF -> THEN` evaluation (gift ID/coins, `repeatEnd` streaks, chat prefixes, per-rule/per-user cooldowns, deduplication) feeding a FIFO priority `ActionQueue` with `pause()`, `resume()`, `clear()`, and fault isolation.
- **Audio & Local TTS:** Local `.mp3`/`.wav` sound alerts and OS/local TTS synthesis with role filters and word blacklists.
- **Browser Overlays (`/overlays/*`):** Alert Box, Goals, Counters, Last X, and Widgets served over local HTTP + WebSocket hub (`ws-hub.ts`) with snapshot replay on connect/reconnect.
- **SQLite Persistence:** Parameterized `sessions`, `events_log`, `gift_cache`, and `cooldowns` tables with isolated test resets.

### P1 — Presets, Webhooks, OBS & Community (v0.2)
- **Presets & Profiles (#07):** Versioned TOML/JSON preset discovery, validation, export/import, atomic switching with rollback, and path-traversal guards (`src/config/preset-manager.ts`).
- **Outbound Webhooks (#08):** Allowlisted HTTP dispatch (`src/actions/webhook.action.ts`) with `AbortController` timeouts, `5xx`/network bounded retries, `4xx` non-retry, and log redaction.
- **OBS WebSocket Control (#08):** Scene switches, source visibility toggles, and non-blocking reconnect handling (`src/actions/obs.action.ts`).
- **Chatbot, Viewer Points & Song Queue (#09):** Rate-limited auto-replies with blacklist scrubbing (`src/actions/chatbot.action.ts`), idempotent `eventId`-keyed `viewer_points`/levels, and persistent `song_queue` with duplicate protection and local HTTP controls.

### P1 — Input, Game Relay & Automation Bridges (v0.3)
- **Keystroke Simulation (#10):** Allowlisted OS key input (`src/actions/keystroke.action.ts`) with hold-duration clamping, rate limits, and guaranteed key release on error/timeout.
- **Game Bridge Relay (#10):** Decoupled `minecraft`, `gta5`, `roblox`, and `custom` relay adapter (`src/actions/game-bridge.action.ts`) gated to local/allowlisted endpoints.
- **Voicemod Action (#11):** Local bridge voice switching (`src/actions/voicemod.action.ts`) with `AbortController` timeouts, timed revert to `defaultVoiceId`, prior-timer cancellation on burst triggers, and clean `dispose()`.
- **Streamer.bot & Stream Deck Bridges (#11):** Allowlisted WebSocket/action relay (`src/integrations/streamer-bot.bridge.ts`) and rate-limited `ws_hub`/webhook deck bridge (`src/integrations/stream-deck.bridge.ts`).

## Security & Operational Notes
- **Default-Off Feature Flags:** Keep `[features]` P1 flags (`presets`, `webhook`, `obs_websocket`, `chatbot`, `song_queue`, `keystroke`, `game_bridge`, `voicemod`, `streamer_bot`, `stream_deck`) set to `false` until explicit allowlists and rate limits are reviewed.
- **Loopback Binding & Asset Isolation:** HTTP and WebSocket servers bind to `127.0.0.1` by default; `/public` excludes secrets, tokens, and DB paths, and overlays contain zero external CDN dependencies.
- **LAN Exposure Warning:** `integrations.stream_deck.allow_lan_bind` defaults to `false`. Enabling LAN access requires network-level firewalling and an explicit entry in `docs/DECISIONS.md`.
- **Credential Redaction:** Tokens, headers, and OBS/bridge secrets must be supplied via environment variables and redacted from logs and error payloads.

## Rollback & Governance
- **Rollback Point:** `v0.1.0-local` remains the clean P0-only fallback tag if any P1 adapter causes runtime regression.
- **Sync Checklist:** Confirm `AI_NOTES.md` marks Issues `#01`–`#11` as `Verified` and record final release notes in `docs/DECISIONS.md`.

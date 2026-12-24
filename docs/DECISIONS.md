# DECISIONS.md — Architecture Decision Log (`weareTik`)

## Initial Draft (Baseline Decisions)
- **DEC-001 (Status: Accepted | Issue: #01):** Use **Node.js + TypeScript** (`127.0.0.1` HTTP + WebSocket daemon) instead of Rust for faster TikTok Webcast/Protobuf connector maintenance and simpler overlay/webhook integration.
- **DEC-002 (Status: Accepted | Issue: #01):** Use **SQLite** locally for `sessions`, `events_log`, `gift_cache`, and `cooldowns` with deterministic per-test resets.
- **DEC-003 (Status: Accepted | Issue: #01):** Isolate live ingestion behind an `EventSource` interface and require **JSONL replay (`fixtures/sample-stream.jsonl`)** before wiring live TikTok connections.
- **DEC-004 (Status: Accepted | Issue: #01):** Keep `weareTik` at **$0 / Rp0 default** by bundling overlay assets locally and avoiding mandatory paid TTS/SaaS APIs.

## Per-Issue Decision Updates
- **Issue #01 Update (Scaffolding & Local Core):** Confirmed `127.0.0.1` default bind, `/api/simulate` endpoint, and decoupled `ReplayAdapter` / stubbed `TikTokLiveAdapter`.
  - **DEC-012 (Status: Accepted | Issue: #01):** Use Node.js v22 built-in `node:sqlite` (`DatabaseSync`) with ESM (`"type": "module"`, `"module": "NodeNext"`) instead of `better-sqlite3` to eliminate native C++ compilation requirements on Windows while maintaining zero-cost local SQLite persistence (`ExperimentalWarning` noted in stderr).
- **Issue #02 Update (Rule Engine & Action Queue):**
  - **DEC-005 (Status: Proposed -> Accepted | Issue: #02):** Finalize gift combo/streak handling so `repeatEnd: true` (or explicit `on_streak_end` rules) triggers final coin-threshold actions while `repeatEnd: false` can still drive live UI progress.
  - **DEC-006 (Status: Accepted | Issue: #02):** Enforce FIFO `ActionQueue` with per-rule and per-user cooldown keys persisted in SQLite/memory so burst gifts cannot overlap audio or TTS.
- **Issue #03 Update (Audio, TTS & Browser Overlays):**
  - **DEC-007 (Status: Accepted | Issue: #03):** Serve overlay HTML/CSS/JS and `.mp3`/`.wav` assets locally from `/overlays/*` and `/assets/*` with zero external CDN dependency.
  - **DEC-008 (Status: Accepted | Issue: #03):** Use OS/local TTS engine as primary adapter with optional free/open-source fallback and word-blacklist filtering prior to enqueueing `tts_speak`.
  - **DEC-013 (Status: Accepted | Issue: #03):** Invoke OS-local TTS binaries strictly via `execFile` with argument arrays or environment variables (Windows PowerShell `System.Speech` via `$env:WEARETIK_TTS_TEXT`, macOS `say`, Linux `espeak-ng`/`espeak`/`spd-say` fallback) and never via shell string interpolation to eliminate command injection risks.
- **Issue #04 Update (Integrations & Phase 2 Controls):**
  - **DEC-009 (Status: Accepted | Issue: #04):** Gate `webhook_post`, `keystroke_send`, `obs_action`, `chat_reply`, and `song_enqueue` behind explicit feature flags and allowlists.
  - **DEC-014 (Status: Accepted | Issue: #04):** Enforce fail-closed defaults (`false` flags, `[]` allowlists) in `load-config.ts`; invoke Windows `SendKeys` strictly via `execFile` + `$env:WEARETIK_KEY` (alphanumeric key regex), and persist `song-queue` locally via atomic JSON write (`.tmp` → `renameSync`) with normalized duplicate-track keys.
- **Issue #05 Update (Live TikTok Connector & Hardening):**
  - **DEC-010 (Status: Accepted | Issue: #05):** Wrap unofficial TikTok LIVE connector with exponential backoff, reconnect state events (`room_status`), and `gift_cache` fallback when metadata is missing.
  - **DEC-015 (Status: Accepted | Issue: #05):** Keep `tiktok-live-connector` as a lazy dynamic runtime import behind an injectable `WebcastClientFactory` so offline builds/tests never require external SDK packages; map `streamEnd` to `room_status` `{ state: "disconnected", message: "ended" }` to avoid mutating `src/connectors/event-source.ts` outside Issue #05 scope.
- **Issue #06 Update (End-to-End Verification & Test Suite):**
  - **DEC-011 (Status: Accepted | Issue: #06):** Mandate isolated temp SQLite databases / table truncation in `beforeEach` for all unit, integration, and replay tests.
  - **DEC-016 (Status: Accepted | Issue: #06):** Lite release readiness verified (25/25 tests, 500-event offline soak, local security/asset audit). Deferred P1 follow-ups: (a) wire `RuleEngine`/`ActionQueue`/action handlers into `src/index.ts` for full daemon orchestration, (b) add `"test": "tsx --test tests/*.test.ts"` script to `package.json`, (c) install/verify optional `tiktok-live-connector` against a live room, and (d) tighten fake-clock `0` edge case in `ChatbotActionHandler` / `KeystrokeActionHandler` / `WebhookActionHandler` rate-limit initialization (`undefined` vs `0`).
- **Release v0.1.0-local Baseline (Freeze — 2026-12-24):**
  - **DEC-017 (Status: Accepted | Release: v0.1.0-local):** Freeze verified baseline (`Issues #01–#06`) bound strictly to `127.0.0.1` with `$0 / Rp0` zero-paid-SaaS posture and local-only overlays (`public/`). Mark `presets`, `webhook`, `obs_websocket`, `keystroke`, `chatbot`, `song_queue`, `voicemod`, `streamer_bot`, `stream_deck`, and `game_bridge` as deferred/flagged for `v0.2+`. Added `"test"` script in `package.json` for reproducible verification.
- **Issue #07 Update (Presets & Profile Management — v0.2):**
  - **DEC-018 (Status: Accepted | Issue: #07):** Adopt versioned `PresetBundle` (`version: "1.0"`) supporting `.toml` (baseline/on-disk) and `.json` (import/export) behind fail-closed `features.presets` + `integrations.presets.allow_runtime_switch`. Enforce strict slug + `realpathSync` symlink containment, atomic `.tmp` → `renameSync` writes, loopback override rejection (`host`/`allow_non_local`), and snapshot policies (`preserve`/`restore`/`reset`) broadcast via `WsHub.broadcastPresetChanged`.
- **Issue #08 Update (Outbound Webhooks & OBS WebSocket Hardening — v0.2):**
  - **DEC-019 (Status: Accepted | Issue: #08):** Attach `x-wearetik-job-id`/`x-wearetik-rule-id` correlation headers, add `0..25%` jitter to webhook retry backoff, and redact sensitive headers via `redactHeaders()`. Validate `webhook_allowed_hosts` as hostname/host:port only (no scheme/whitespace). Support `set_source_visibility` (keeping `set_source_visible` alias) and allowlisted `trigger_hotkey` on `ObsActionHandler`; reference OBS passwords strictly by env-var name (`obs_password_env`).
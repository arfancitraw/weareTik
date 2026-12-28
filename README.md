# weareTik

**Local-first TikTok LIVE automation, rule engine, and browser-source overlay daemon.**

![Version](https://img.shields.io/badge/version-v1.0.0--local-blue)
![Node.js](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen)
![TypeScript](https://img.shields.io/badge/typescript-strict-3178c6)
![Cost](https://img.shields.io/badge/default%20cost-%240%20%2F%20Rp0-success)
![Bind](https://img.shields.io/badge/default%20bind-127.0.0.1-informational)
[![Support on Saweria](https://img.shields.io/badge/Support-Saweria-faae2b?style=flat&logo=buy-me-a-coffee&logoColor=1f2937)](https://saweria.co/arfancitraw)

`weareTik` is a zero-cost, local-first Node.js/TypeScript alternative to cloud-hosted TikTok LIVE automation dashboards. It binds strictly to `127.0.0.1`, stores state in local SQLite (`node:sqlite`), serves self-contained browser-source overlays for **OBS Studio**, **Streamlabs**, and **TikTok LIVE Studio** with zero external CDN dependencies, and keeps every Phase 2 integration behind fail-closed feature flags and allowlists.

> **Rollback Baselines:** Tag `v0.1.0-local` (`6579e64`) preserves P0-only core; `v0.3.0-local` (`e807d9e`) locks Issues `#01–#11`; `v1.0.0-local` adds full daemon wiring, local Web Control Dashboard (`/dashboard`), Legacy WebSocket Game Compatibility (`ws://127.0.0.1:21213/`), and `last-events.html` + `subathon-timer.html` (`Issues #01–#16`).

---

## Table of Contents
- [Architecture](#architecture)
- [Feature Matrix (P0 & P1)](#feature-matrix-p0--p1)
- [Prerequisites & Installation](#prerequisites--installation)
- [Quick Start](#quick-start)
- [Configuration Reference](#configuration-reference)
- [Browser-Source Overlays](#browser-source-overlays)
- [HTTP & WebSocket API Reference](#http--websocket-api-reference)
- [Project Structure](#project-structure)
- [Testing, Soak Verification & Security Audit](#testing-soak-verification--security-audit)
- [Security Boundaries & Operational Caveats](#security-boundaries--operational-caveats)
- [Rollback & Governance Docs](#rollback--governance-docs)

---

## Architecture

```mermaid
flowchart LR
  Replay["ReplayAdapter (JSONL)"] --> Bus["EventBus"]
  Live["TikTokLiveAdapter (DEC-010)"] --> Bus
  Sim["POST /api/simulate"] --> Bus
  Bus --> DB["SqliteStore (node:sqlite)"]
  Bus --> Rules["RuleEngine (dedupe, streaks, cooldowns)"]
  Rules -->|"ActionJob[]"| Queue["Priority FIFO ActionQueue"]
  Queue --> P0["P0 Actions: Audio / TTS / Overlay"]
  Queue --> P1["P1 Flagged Actions & Bridges"]
  P0 --> WS["WsHub (ws://127.0.0.1:3100/ws)"]
  P1 --> WS
  WS --> Overlays["/overlays/*.html (zero-CDN)"]
```

- **Decoupled ingestion:** `EventSource` adapters (`replay`, `tiktok-live`) are completely isolated from `rule-engine.ts` and `action-queue.ts`.
- **Serialized execution:** `ActionQueue` executes one job at a time across 4 priority tiers (`critical` > `high` > `normal` > `low`) with error boundaries and optional timeouts so burst gifts never overlap audio or deadlock.
- **Offline-first QA:** Develop, replay, soak-test, and verify security with zero outbound network calls using `fixtures/sample-stream.jsonl` and `scripts/verify-local.ts`.

---

## Feature Matrix (P0 & P1)

| Issue | Area | Module | Flag | Default | Decisions |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `#01` | Core daemon, HTTP/WS, SQLite, Replay | `src/index.ts`, `src/server/*`, `src/storage/sqlite.db.ts`, `src/connectors/replay.adapter.ts` | Always on | Enabled (`127.0.0.1`) | `DEC-001`–`DEC-004`, `DEC-012` |
| `#02` | Rule engine, dedupe, streaks, FIFO queue | `src/engine/rule-engine.ts`, `src/engine/action-queue.ts` | Always on | Enabled | `DEC-005`, `DEC-006` |
| `#03` | Local audio, OS TTS, 4 overlays + WS replay | `src/actions/{audio,tts,overlay}.action.ts`, `public/overlays/*.html` | Always on | Enabled | `DEC-007`, `DEC-008`, `DEC-013` |
| `#04` | Flagged integrations foundation | `src/actions/{webhook,keystroke,obs,chatbot,song-queue}.action.ts` | Per-feature | `false` | `DEC-009`, `DEC-014` |
| `#05` | Live TikTok connector & `gift_cache` | `src/connectors/tiktok-live.adapter.ts` | `--source tiktok-live` | Optional SDK | `DEC-010`, `DEC-015` |
| `#06` | Test matrix, 500-event soak, security audit | `tests/*.test.ts`, `scripts/verify-local.ts` | Dev/CI | — | `DEC-011`, `DEC-016` |
| `#07` | Presets & profile management | `src/config/preset-manager.ts`, `config/presets/default.toml` | `features.presets` | `false` | `DEC-018` |
| `#08` | Outbound webhooks & OBS WebSocket hardening | `src/actions/{webhook,obs}.action.ts` | `features.webhook` / `obs_websocket` | `false` | `DEC-019` |
| `#09` | Chatbot templates, viewer points, SQLite song queue | `src/actions/{chatbot,song-queue}.action.ts`, `src/storage/sqlite.db.ts` | `features.chatbot` / `song_queue` | `false` | `DEC-020` |
| `#10` | Keystroke `tap`/`hold` & Game Bridge relay | `src/actions/{keystroke,game-bridge}.action.ts` | `features.keystroke` / `game_bridge` | `false` | `DEC-021` |
| `#11` | Voicemod, Streamer.bot & Stream Deck bridges | `src/actions/voicemod.action.ts`, `src/integrations/*.bridge.ts` | `features.voicemod` / `streamer_bot` / `stream_deck` | `false` | `DEC-022` |
| `#12` | Full daemon pipeline wiring & event parity (`subscribe`, `team_member`, `viewer_count`, avatars) | `src/index.ts`, `src/connectors/*` | Always on | Enabled | `DEC-024` |
| `#13` | Legacy WebSocket compatibility server (`ws://127.0.0.1:21213/`) & `%placeholder%` webhooks | `src/integrations/legacy-compat.ws.ts` | `features.legacy_compat` | `false` | `DEC-025` |
| `#14` | Zero-CDN Local Web Control Dashboard (`/dashboard`) & overlay `?hideStatus=1` | `public/dashboard/*` | Always on | Enabled (`127.0.0.1`) | `DEC-026` |
| `#15` | `last-events.html`, `subathon-timer.html` & `GET /api/assets` | `public/overlays/{last-events,subathon-timer}.html` | Always on | Enabled | `DEC-027` |
| `#16` | Full wired-daemon E2E verification & `v1.0.0-local` release | `tests/daemon-e2e.test.ts`, `scripts/verify-local.ts` | Dev/CI | — | `DEC-028` |

---

## Prerequisites & Installation

- **Node.js:** `>= 22.5.0` (uses built-in `node:sqlite` — no C++ compiler / `node-gyp` needed on Windows).
- **npm:** bundled with Node.js. *(On Windows PowerShell where script execution is restricted, use `npm.cmd` and `npx.cmd`.)*
- **Optional (Live TikTok room only):** `tiktok-live-connector` is loaded dynamically only when connecting to a live room with no mock factory (`DEC-015`).

```bash
git clone git@github.com:arfancitraw/weareTik.git
cd weareTik
npm install
npm run typecheck
npm run build
npm test
```

---

## Quick Start

### 1. Run Offline Replay Mode (Recommended First Check)
```bash
npm run replay
```
This starts the daemon on `http://127.0.0.1:3100`, creates a local SQLite database at `./data/wearetik.sqlite`, and replays `fixtures/sample-stream.jsonl`.

### 2. Run Compiled Production Build
```bash
npm run build
npm start
```

### 3. Simulate an Event via HTTP
```bash
curl -X POST http://127.0.0.1:3100/api/simulate \
  -H "Content-Type: application/json" \
  -d '{
    "eventId": "demo-gift-1",
    "type": "gift",
    "user": { "userId": "u104", "uniqueId": "rani_gift", "nickname": "Rani" },
    "payload": { "giftId": "5655", "giftName": "Rose", "diamondCount": 1, "repeatCount": 5, "repeatEnd": true }
  }'
```

### 4. Environment & CLI Overrides
| Variable / Flag | Purpose | Default |
| :--- | :--- | :--- |
| `--config <path>` / `WEARETIK_CONFIG` | TOML config file path | `config/rules.toml` (fallback: `config/rules.example.toml`) |
| `--source <mode>` / `WEARETIK_SOURCE` | `replay` \| `mock` \| `tiktok-live` | `replay` |
| `WEARETIK_HOST` | Bind host (loopback enforced unless `allow_non_local = true`) | `127.0.0.1` |
| `WEARETIK_PORT` | HTTP & WebSocket port | `3100` |
| `WEARETIK_DB_PATH` | SQLite file path or `:memory:` | `./data/wearetik.sqlite` |

---

## Configuration Reference

Copy `config/rules.example.toml` to `config/rules.toml` (ignored by Git) to customize your setup. All P1 feature flags default to `false` (fail-closed):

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
replay_interval_ms = 300
tiktok_username = ""

[features]
webhooks_enabled = false
keystrokes_enabled = false
obs_enabled = false
chatbot_enabled = false
song_queue_enabled = false
presets = false
game_bridge = false
voicemod = false
streamer_bot = false
stream_deck = false
```

### Optional `[integrations.*]` Sections
All allowlists default to empty (`[]`) or loopback-only (`["127.0.0.1", "localhost"]`). Secrets (such as OBS passwords) must be referenced by environment variable name, **never** plaintext:

- **Webhooks:** `webhook_allowed_hosts` (hostname or `host:port` only), `webhook_timeout_ms` (`5000`), `webhook_max_retries` (`2`, range `0..5`).
- **OBS WebSocket:** `obs_ws_url` (`ws://127.0.0.1:4455`), `obs_allowed_scenes`, `obs_allowed_sources`, `obs_allowed_hotkeys`, `obs_password_env`, `obs_timeout_ms` (`3000`).
- **Keystrokes:** `keystroke_allowed_keys`, `keystroke_rate_limit_ms` (`500`), `keystroke_max_hold_ms` (`2000`), `keystroke_max_actions_per_minute` (`30`).
- **Chatbot & Points:** `chatbot_allowed_commands`, `chatbot_rate_limit_ms` (`2000`), `chatbot_blacklist`, `points_level_base` (`100`).
- **Song Queue:** `song_queue_file` (`./data/song-queue.json`), `song_queue_max_size` (`50`), `song_queue_per_user_limit` (`3`).
- **`[integrations.presets]`:** `enabled`, `presets_dir` (`./config/presets`), `active_preset` (`"default"`), `allow_runtime_switch` (`false`).
- **`[integrations.game_bridge]`:** `target` (`minecraft` \| `gta5` \| `roblox` \| `custom`), `relay_url` (`http://127.0.0.1:4567/relay`), `allowed_hosts`, `timeout_ms` (`3000`), `max_actions_per_minute` (`30`).
- **`[integrations.voicemod]`:** `bridge_url` (`http://127.0.0.1:59129`), `timeout_ms` (`2000`), `default_voice_id` (`"clean"`).
- **`[integrations.streamer_bot]`:** `ws_url` (`ws://127.0.0.1:8081`), `timeout_ms` (`3000`), `action_allowlist`.
- **`[integrations.stream_deck]`:** `bridge_mode` (`"ws_hub"` \| `"webhook"`), `allow_lan_bind` (`false`), `rate_limit_per_sec` (`5`), `webhook_url`.

---

## Browser-Source Overlays

Add any of the URLs below as a **Browser Source** in OBS Studio, Streamlabs, or TikTok LIVE Studio. All overlays are 100% self-contained (inline CSS/JS, transparent background, auto-reconnect, XSS-safe `textContent` rendering, zero external CDN URLs):

| Overlay | Local URL | Purpose | Recommended Size |
| :--- | :--- | :--- | :--- |
| Alerts | `http://127.0.0.1:3100/overlays/alerts.html` | Animated `chat`, `like`, `follow`, `share`, `gift` streak alerts | `460 × 600` |
| Goals | `http://127.0.0.1:3100/overlays/goals.html` | Diamond goal bar & session counters (replays `overlay:goal_update`) | `460 × 180` |
| Counters | `http://127.0.0.1:3100/overlays/counters.html` | Dynamic multi-counter cards (replays `overlay:counter_update`) | `560 × 160` |
| Widgets | `http://127.0.0.1:3100/overlays/widgets.html?hideStatus=1` | Status banner & active preset widget (replays `overlay:widget_state`) | `460 × 260` |
| Last Events | `http://127.0.0.1:3100/overlays/last-events.html?hideStatus=1` | Latest Follower, Latest Gifter, Latest Gift | `400 × 260` |
| Subathon Timer | `http://127.0.0.1:3100/overlays/subathon-timer.html?seconds=600&hideStatus=1` | Countdown timer incremented by gifts/follows/subs | `280 × 150` |
| Control Dashboard | `http://127.0.0.1:3100/dashboard` | Local 5-tab control UI (Live, Presets/Queue, Overlays/Compat, Community, Flags) | Browser |

### Live Overlay Screenshots

| Alerts Overlay (`alerts.html`) | Goals Overlay (`goals.html`) |
| :---: | :---: |
| ![weareTik Alerts Overlay](docs/images/overlay-alerts.png) | ![weareTik Goals Overlay](docs/images/overlay-goals.png) |

| Counters Overlay (`counters.html`) | Widgets Overlay (`widgets.html`) |
| :---: | :---: |
| ![weareTik Counters Overlay](docs/images/overlay-counters.png) | ![weareTik Widgets Overlay](docs/images/overlay-widgets.png) |

*(All four overlays automatically replay the latest server snapshots when opened or reconnected after a network hiccup.)*

---

## HTTP & WebSocket API Reference

### Core & Connector Endpoints
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Daemon health, uptime, `sourceMode`, `connectionState`, `wsClients` |
| `POST` | `/api/simulate` | Inject a canonical `LiveEvent` (`64 KB` body cap, returns `202`) |
| `GET` | `/api/session` | Session metadata and aggregated counters (`events`, `likes`, `follows`, `shares`, `diamonds`) |
| `POST` | `/api/connector/start` | Start/restart connector with optional `{ "username": "@handle" }` (`501` if unwired) |
| `POST` | `/api/connector/stop` | Stop active connector (`501` if unwired) |
| `GET` | `/overlays/*` | Static zero-CDN browser overlays with path-traversal protection |

### Presets Endpoints (Issue `#07` — Gated by `features.presets`)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/presets` | List available presets and active preset name |
| `POST` | `/api/presets/activate` | Atomically validate & switch active preset (`{ "name": "..." }`) |
| `POST` | `/api/presets/import` | Import JSON `PresetBundle` (`{ "preset": {...}, "overwrite": false }`) |
| `GET` | `/api/presets/:name/export` | Export validated preset bundle as JSON |

### Community Endpoints (Issue `#09`)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/points?limit=20` | Leaderboard of top viewers by loyalty points |
| `GET` | `/api/points/:uniqueId` | Fetch a viewer's points and deterministic level |
| `GET` | `/api/songs` | List persistent song queue entries |
| `POST` | `/api/songs/:id/skip` | Mark song entry as `skipped` |
| `DELETE` | `/api/songs` | Clear song queue |

### WebSocket Hub (`ws://127.0.0.1:3100/ws`)
All frames follow `{ "type": "...", "timestamp": "ISO-8601", "data": {} }`:
- `snapshot` — sent on connect (`sessionId`, `connectionState`, `totals`)
- `event` — normalized `LiveEvent`
- `room_status` — connector state transitions (`idle`, `connecting`, `connected`, `reconnecting`, `disconnected`, `error`)
- `overlay:alert` — pushed alert cards
- `overlay:goal_update` / `overlay:counter_update` / `overlay:widget_state` — keyed state snapshots (replayed on connect/reconnect)
- `bridge:stream_deck` — scoped Stream Deck bridge events (opt-in, does not affect overlays)

---

## Project Structure

```text
weareTik/
├── config/
│   ├── rules.example.toml          # Safe default-off configuration template
│   └── presets/default.toml        # Baseline v0.1.0-local preset bundle
├── docs/
│   ├── challenge-specification.md  # Feature matrix & canonical event schema
│   ├── DECISIONS.md                # Architecture decision log (DEC-001..DEC-023)
│   └── images/                     # Live overlay screenshots
├── fixtures/
│   └── sample-stream.jsonl         # Deterministic offline replay fixture
├── issues/                         # Planning docs for Issues #01–#11
├── public/overlays/                # Zero-CDN OBS/TikTok LIVE Studio HTML overlays
├── scripts/
│   └── verify-local.ts             # Offline 500-event replay soak & security audit
├── src/
│   ├── index.ts                    # Daemon bootstrap & graceful shutdown
│   ├── config/                     # TOML loader & PresetManager
│   ├── connectors/                 # EventSource contract, ReplayAdapter, TikTokLiveAdapter
│   ├── engine/                     # EventBus, RuleEngine, Priority FIFO ActionQueue
│   ├── actions/                    # Audio, TTS, Overlay, Webhook, OBS, Chatbot, Song, Keystroke, Game Bridge, Voicemod
│   ├── integrations/               # Streamer.bot & Stream Deck bridges
│   ├── server/                     # LocalHttpServer & WsHub
│   └── storage/                    # SqliteStore (node:sqlite WAL mode)
├── tests/                          # 13 isolated test suites (59 unit/integration tests)
├── AI_NOTES.md                     # Operational issue tracking log
├── CLAUDE.md                       # Governance & agent authority order
└── RELEASE_NOTES.md                # v0.3.0-local release notes
```

---

## Testing, Soak Verification & Security Audit

All tests follow `DEC-011` (fresh `:memory:` or temp SQLite database per test, zero external network calls):

```bash
npm run typecheck
npm run build
npm test
npx tsx scripts/verify-local.ts
```

Latest verified `v0.3.0-local` baseline:
- `typecheck` / `build`: exit `0`
- `npm test`: **59/59 passed** across **13 suites**
- `scripts/verify-local.ts`: **PASS** (`500` submitted / `481` unique persisted, `174` queue jobs completed, `0` dropped/failed/stuck, `677` WS frames, reconnect replayed all 4 snapshot types, heap delta `-0.24 MB`, `4` overlays verified with zero external URLs)

---

## Security Boundaries & Operational Caveats

- **Loopback by default:** `load-config.ts` refuses to bind non-loopback hosts unless `allow_non_local = true` is explicitly set.
- **No external CDN / no secrets in `public/`:** Enforced by automated tests and `scripts/verify-local.ts`.
- **No shell string interpolation:** OS TTS (`DEC-013`) and Windows keystrokes (`DEC-014`) use `execFile` + environment variables only.
- **LAN exposure warning:** `integrations.stream_deck.allow_lan_bind` defaults to `false`; enabling LAN access requires firewall rules and a `docs/DECISIONS.md` entry.
- **Node.js `node:sqlite` warning:** Node.js v22 emits `ExperimentalWarning: SQLite` on stderr (expected, tracked in `DEC-012`).
- **Windows `SIGTERM` behavior:** Interactive `Ctrl+C` (`SIGINT`) invokes the graceful shutdown handler cleanly; forceful `child.kill("SIGTERM")` on Windows bypasses JS signal listeners.
- **Daemon wiring note (`DEC-016`):** Core runtime modules and action handlers are independently tested and ready; full automatic wiring of `RuleEngine`, `ActionQueue`, and optional P1 handlers inside `src/index.ts` can be composed per deployment profile.

---

## Rollback & Governance Docs

- **Rollback to P0-only core (`v0.1.0-local`):**
  ```bash
  git checkout -b hotfix/rollback-v0.1 v0.1.0-local
  ```
- **Governance & Logs:** [`CLAUDE.md`](CLAUDE.md) · [`docs/challenge-specification.md`](docs/challenge-specification.md) · [`docs/DECISIONS.md`](docs/DECISIONS.md) · [`AI_NOTES.md`](AI_NOTES.md) · [`RELEASE_NOTES.md`](RELEASE_NOTES.md)

---

## Support This Project

`weareTik` is free and open-source (`$0 / Rp0` default). If it helps your live streams, overlays, or engineering workflow, you can support ongoing development here (similar to Buy Me a Coffee):

- **Saweria:** [https://saweria.co/arfancitraw](https://saweria.co/arfancitraw)

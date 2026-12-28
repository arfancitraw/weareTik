# Challenge Specification: weareTik (Local-First Live Automation Daemon)

## 1. Overview & Product Identity
- **Application Name:** `weareTik`
- **Architecture Style:** Local-first Node.js / TypeScript daemon (`127.0.0.1`) serving a local control dashboard, WebSocket event bus, and browser-source overlays for OBS Studio, Streamlabs, and TikTok LIVE Studio.
- **Cost Posture:** Zero paid SaaS dependencies by default (`$0 / Rp0`); uses local files, SQLite persistence, OS/local TTS engines, and optional free/open-source fallbacks.
- **Connectivity Boundary:** Local runtime, rule evaluation, queue serialization, and browser overlays run locally; live ingestion from TikTok LIVE rooms requires outbound network access, while deterministic development, soak testing, and QA run 100% offline via JSONL replay fixtures and simulation endpoints.

## 2. Governance, Precedence & Agent Workflow
- **Authority Order:** `CLAUDE.md` -> `docs/challenge-specification.md` -> `docs/DECISIONS.md` -> `issues/issue-0X-*.md` -> `AI_NOTES.md`.
- **Roles (Antigravity Workflow):**
  - **Orchestrator:** Owns issue sequencing, dependency gates, and file ownership; prevents concurrent edits to shared entrypoints (`src/index.ts`).
  - **Neon (Planning):** Breaks down requirements, edge cases, and test matrices; proposes `DEC-###` entries before risky changes.
  - **Hydrogen (Execution):** Implements scoped files only, runs verification commands, updates `AI_NOTES.md` and `docs/DECISIONS.md` per issue update, and reports concise diffs.
- **Issue Gate:** Offline `ReplayAdapter` and `POST /api/simulate` verification must pass before wiring live TikTok Webcast ingestion into core automation.

## 3. Complete Feature Matrix (Existing Platform Parity & Scope)
| Capability Area                                     | Existing Platform Reference Features                                                                                                                                             | `weareTik` Scope                                                                                                          | Priority     |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ | :----------- |
| **Live Ingestion**                                  | Connect by `@username` without password; ingest Gift (with streak/combo & coin/diamond value), Chat, Like, Follow, Share, Subscribe/Sub Emotes, Team Member levels, Viewer Count | Normalized `LiveEvent` union over `EventSource` trait with reconnect/backoff and `ReplayAdapter`                          | MVP (P0)     |
| **Rule Engine**                                     | `IF (Trigger) -> THEN (Action)` by gift ID/name, coin threshold, like/viewer milestones, chat commands, regex/keyword filters, cooldowns                                         | Deterministic rule evaluator with per-rule/per-user cooldowns, streak-end handling, deduplication, and dry-run evaluation | MVP (P0)     |
| **Action Queue**                                    | Serialized alert/audio/TTS queue to prevent overlap during gift bursts                                                                                                           | FIFO priority queue with configurable concurrency guards, pause/resume/clear, and error boundaries                        | MVP (P0)     |
| **Audio & TTS**                                     | Local sound alerts (`.mp3`/`.wav`), volume/cooldown control, TTS for chat/gifts/follows, user filters, word blacklists                                                           | Local audio player adapter + OS/local TTS engine with optional free/open-source fallback                                  | MVP (P0)     |
| **Voice Effects (Voicemod)**                        | Real-time voice modulation triggered by gift/event actions                                                                                                                       | Flagged adapter (`voicemod_action`) behind local bridge/SDK config; disabled by default in v0.1                           | Phase 2 (P1) |
| **Browser Overlays**                                | Alert Box, Goals & Progress Bars, Counters, Last X lists (Followers/Gifters/Gifts), Subathon Timer, Coin Jar, Wheel of Actions                                                   | Local HTTP static server + WebSocket hub (`http://127.0.0.1:<port>/overlays/*`) with bundled assets and snapshot replay   | MVP (P0)     |
| **Presets & Scene Bundles**                         | Saved rule/overlay profiles and multi-widget scene layouts for quick switching                                                                                                   | Versioned TOML/JSON profile presets with export/import and snapshot restore                                               | Phase 2 (P1) |
| **Integrations & Controls**                         | Local/external HTTP webhooks, keystroke/OS input simulation, OBS WebSocket scene/source control, auto-reply chatbot, song request queue                                          | Modular action adapters (`webhook`, `keystroke`, `obs-websocket`, `chatbot`, `song-queue`) behind feature flags           | Phase 2 (P1) |
| **Automation Bridges (Streamer.bot & Stream Deck)** | External action triggers, multi-step bot workflows, hardware deck button sync                                                                                                    | Local event/WebSocket bridge (`ws-hub.ts`) + webhook/CLI adapters with allowlists and rate limits                         | Phase 2 (P1) |
| **Game Integrations**                               | Interactive bridges/plugins for Minecraft, GTA 5, and Roblox triggered by gifts/commands                                                                                         | Decoupled bridge adapters (`webhook_post` / `keystroke_send` / local RCON/mod relays) outside core rule engine            | Phase 2 (P1) |
| **Session & Caching**                               | Gift catalog/ID mapping, avatar caching, session totals, exportable logs                                                                                                         | SQLite tables (`sessions`, `events_log`, `gift_cache`, `cooldowns`) with deterministic test resets                        | MVP (P0)     |
| **QA & Replay**                                     | Manual test triggers                                                                                                                                                             | `POST /api/simulate` + `fixtures/*.jsonl` paced replay + `scripts/verify-local.ts`                                        | MVP (P0)     |

## 4. Non-Goals & Security Boundaries
- Bind HTTP and WebSocket listeners strictly to `127.0.0.1` by default; disallow LAN exposure unless explicitly enabled and reviewed.
- Never expose secrets, tokens, raw DB files, or internal paths under `/public`.
- Keep all overlay HTML/CSS/JS, fonts, audio, and media bundled locally with zero external CDN dependencies.
- Keep P1 actions (`webhook_post`, `keystroke_send`, `obs_action`, `chat_reply`, `song_enqueue`, `voicemod_action`, `game_bridge_action`) disabled by default (`false`) and gated by explicit allowlists and rate limits.
- Isolate unofficial TikTok Webcast connectors inside `src/connectors/tiktok-live.adapter.ts` so schema drift does not break `rule-engine.ts` or `action-queue.ts`.

## 5. Canonical Event Schema (TypeScript)

```ts
export type LiveEventType =
  | "gift"
  | "chat"
  | "like"
  | "follow"
  | "share"
  | "subscribe"
  | "team_member"
  | "viewer_count"
  | "room_status";

export interface ActorIdentity {
  userId: string;
  uniqueId: string; // @handle without leading '@'
  nickname: string;
  avatarUrl?: string;
  isSubscriber?: boolean;
  isModerator?: boolean;
  teamLevel?: number;
}

export interface BaseLiveEvent<T LiveEventType, P extends> {
  eventId: string;
  schemaVersion: "1.0";
  type: T;
  roomId: string;
  timestampMs: number;
  source: "live" | "replay" | "mock";
  actor?: ActorIdentity;
  payload: P;
}

export interface GiftPayload {
  giftId: number;
  giftName: string;
  diamondCount: number;
  coinValue: number;
  repeatCount: number;
  repeatEnd: boolean; // true when combo/streak finalizes
  comboId?: string;
}

export interface ChatPayload {
  message: string;
  emotes?: Array<{ id: string; label: string; position?: number }>;
}

export interface LikePayload {
  likeCount: number;
  totalLikes: number;
}

export interface FollowPayload {
  followed: true;
}

export interface SharePayload {
  shareCount: number;
}

export interface SubscribePayload {
  months: number;
  tier?: string;
  isGift?: boolean;
}

export interface TeamMemberPayload {
  level: number;
  badgeName?: string;
}

export interface ViewerCountPayload {
  viewerCount: number;
}

export interface RoomStatusPayload {
  status: "connected" | "reconnecting" | "disconnected" | "ended";
  reason?: string;
}

export type LiveEvent =
  | BaseLiveEvent<"gift", GiftPayload>
  | BaseLiveEvent<"chat", ChatPayload>
  | BaseLiveEvent<"like", LikePayload>
  | BaseLiveEvent<"follow", FollowPayload>
  | BaseLiveEvent<"share", SharePayload>
  | BaseLiveEvent<"subscribe", SubscribePayload>
  | BaseLiveEvent<"team_member", TeamMemberPayload>
  | BaseLiveEvent<"viewer_count", ViewerCountPayload>
  | BaseLiveEvent<"room_status", RoomStatusPayload>;
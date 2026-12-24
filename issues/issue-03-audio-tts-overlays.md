# Issue #03 — Local Audio, TTS Actions & Browser-Source Overlays (`weareTik`)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-007`, `DEC-008`, `DEC-011`, `DEC-012`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid TTS/SaaS APIs, zero external CDN)

> **Prerequisite Notes:**
> 1. `docs/challenge-specification.md` is referenced in `CLAUDE.md` and the handoff authority order, but is not yet present in this repository. Use [`src/engine/rule-engine.ts`](../src/engine/rule-engine.ts) (`ActionJob`), [`src/server/ws-hub.ts`](../src/server/ws-hub.ts), and the contracts below as the working baseline. Reconcile any future differences via a new `DEC-###` entry in `docs/DECISIONS.md`.
> 2. `package.json` still has no `"test"` script and is outside strict file ownership; run existing and any temporary verification tests via `npx tsx --test tests/*.test.ts`.

---

## 1. Context & Authority Order

Read and follow these documents in order before writing code:
1. [`CLAUDE.md`](../CLAUDE.md)
2. `docs/challenge-specification.md` *(if present)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-007`, `DEC-008`)
4. [`issues/issue-03-audio-tts-overlays.md`](./issue-03-audio-tts-overlays.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Objective & Scope

### In Scope
Implement local sound alert playback, OS/local TTS synthesis with role filtering, template interpolation (`{user}`, `{gift}`, `{message}`), and word-blacklist scrubbing, overlay action handlers, WebSocket snapshot replay on client connect/reconnect (`overlay:goal_update`, `overlay:counter_update`, `overlay:widget_state`), and four zero-CDN browser-source overlays served locally from `127.0.0.1`.

### Out of Scope (Do Not Implement in Issue #03)
- Webhooks, keystroke automation, OBS WebSocket, chatbot replies, song queue (Issue #04).
- Live TikTok connector SDK wiring (Issue #05).
- Editing `src/index.ts`, `src/server/http-server.ts`, `src/engine/*`, or `package.json` (keep strictly inside scoped file ownership below).
- External/paid TTS APIs (ElevenLabs, OpenAI TTS, Google Cloud TTS, etc.) or CDN fonts/scripts.

---

## 3. Scoped File Ownership

Do not create or edit files outside the list below:

| File | Action | Responsibility & Key Exports |
| :--- | :--- | :--- |
| `src/actions/audio.action.ts` | Create | Local `.mp3`/`.wav` alert player adapter (`AudioActionHandler`, `AudioPlayer`, `resolveSafeAssetPath`) compatible with `ActionJob` (`sound_play`). |
| `src/actions/tts.action.ts` | Create | Local/OS TTS adapter (`TtsActionHandler`, `TtsSynthesizer`, `renderTtsTemplate`, `scrubBlacklistedWords`) with role filters, template interpolation, blacklist filtering, and zero shell injection (`tts_speak`). |
| `src/actions/overlay.action.ts` | Create | `ActionJob` handlers (`OverlayActionHandler`, `OverlayBroadcaster`) dispatching `overlay:alert`, `overlay:goal_update`, `overlay:counter_update`, and `overlay:widget_state`. |
| `src/server/ws-hub.ts` | Edit (Minimal) | Track latest `overlay:goal_update`, `overlay:counter_update`, and `overlay:widget_state` snapshots (keyed by ID) and replay them on client connect/reconnect. Preserve existing `snapshot`, `event`, `room_status`, and heartbeat behavior. |
| `public/overlays/alerts.html` | Update | Zero-CDN alert overlay handling `overlay:alert` and live `event` frames with auto-reconnect. |
| `public/overlays/goals.html` | Update | Zero-CDN goal bar overlay handling `overlay:goal_update` snapshot replay + live updates. |
| `public/overlays/counters.html` | Create | Zero-CDN counter cards overlay handling `overlay:counter_update` snapshot replay + live updates. |
| `public/overlays/widgets.html` | Create | Zero-CDN widget state overlay (e.g., last event / banner / status box) handling `overlay:widget_state` snapshot replay + live updates. |
| `AI_NOTES.md` | Update | Issue #03 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for OS-specific TTS binary choices or fallback changes if needed. |

---

## 4. Architecture & Data Flow

```mermaid
flowchart LR
  Job["ActionJob (from ActionQueue)"] --> Audio["audio.action.ts (sound_play)"]
  Job --> TTS["tts.action.ts (tts_speak)"]
  Job --> Overlay["overlay.action.ts"]
  Audio --> OS_Audio["Local Audio Player (.mp3/.wav)"]
  TTS --> Filter["Role + Template + Blacklist Filter"]
  Filter --> OS_TTS["OS/Local TTS Binary"]
  Overlay --> WsHub["WsHub (127.0.0.1/ws)"]
  WsHub -->|"Replay on connect"| Alerts["/overlays/alerts.html"]
  WsHub -->|"overlay:goal_update"| Goals["/overlays/goals.html"]
  WsHub -->|"overlay:counter_update"| Counters["/overlays/counters.html"]
  WsHub -->|"overlay:widget_state"| Widgets["/overlays/widgets.html"]
```

---

## 5. Technical Specifications

### 5.1 Local Audio Action (`src/actions/audio.action.ts`)
- **Supported Extensions:** Allowlist `.mp3`, `.wav` only (reject all other extensions).
- **Path Safety (`DEC-007`):** Resolve requested audio file strictly inside `assetsDir` (default `path.resolve("public/assets")`). Reject `..` segments, absolute paths escaping `assetsDir`, or missing files with a structured result (`{ played: false, reason }`) rather than crashing `ActionQueue`.
- **Injectable Player Interface:**
  ```ts
  export interface AudioPlayer {
    play(filePath: string, options: { volume: number; timeoutMs?: number }): Promise<void>;
  }
  ```
- **Default OS/Local Player:** Uses `spawn` / `execFile` with argument arrays (no shell interpolation):
  - Windows: PowerShell `Media.SoundPlayer` for `.wav` (or available local CLI player).
  - macOS: `afplay`.
  - Linux: `ffplay -nodisp -autoexit` or `aplay` (for `.wav`).
  - If no local binary is available or the file is missing, log a clear warning and resolve cleanly (never hang or deadlock `ActionQueue`).
- **ActionJob Contract:**
  - `actionType === "sound_play"`
  - `job.payload.file` (relative filename under `assetsDir`), optional `job.payload.volume` (clamped `0..1`, default `0.8`).

### 5.2 OS/Local TTS Action (`src/actions/tts.action.ts`)
- **Role Filtering (`DEC-008`):**
  - Support `allowedRoles?: string[]` (e.g., `["viewer", "subscriber", "moderator", "host"]`).
  - Derive role from `job.payload.role` or `job.payload.user?.role` (default `"viewer"`). Skip cleanly when role is not allowed.
- **Template Interpolation:**
  - `renderTtsTemplate(template, context)` supports `{user}`, `{gift}`, `{message}` with safe fallback empty strings (never leaves raw `undefined` / `null`).
  - Enforce `maxLength` cap (default `200` chars) before synthesis.
- **Word-Blacklist Scrubbing:**
  - `scrubBlacklistedWords(text, blacklist, mode)`:
    - Case-insensitive word-boundary matching.
    - Modes: `"drop"` (skip entire TTS job when a banned word appears) or `"redact"` (replace matched word with `"***"` / blank).
    - Default mode: `"drop"` for safety.
- **Zero Command Injection (Critical Security Rule):**
  - **NEVER** pass viewer chat text through a shell string (`exec(...)`).
  - Always pass sanitized text via `execFile`/`spawn` argument array or process `stdin` / environment variable (e.g., on Windows pass text via env var `$env:WEARETIK_TTS_TEXT` to `System.Speech.Synthesis.SpeechSynthesizer`).
- **Primary OS/Local Adapter & Fallback:**
  - Windows: PowerShell `System.Speech.Synthesis.SpeechSynthesizer` (reads `$env:WEARETIK_TTS_TEXT`, optional `rate`/`volume`).
  - macOS: `say`.
  - Linux: `espeak-ng`, fallback `espeak`, fallback `spd-say`.
  - Optional injectable `TtsSynthesizer` interface so tests run offline with zero audio hardware.
- **ActionJob Contract:**
  - `actionType === "tts_speak"`
  - Supports `template`, `message`, `voice`, `rate`, `volume`, `allowedRoles`.

### 5.3 Overlay Action (`src/actions/overlay.action.ts`)
Define minimal decoupled interface:
```ts
export interface OverlayBroadcaster {
  broadcastAlert(data: Record<string, unknown>): void;
  broadcastGoalUpdate(goalId: string, data: Record<string, unknown>): void;
  broadcastCounterUpdate(counterId: string, data: Record<string, unknown>): void;
  broadcastWidgetState(widgetId: string, data: Record<string, unknown>): void;
}
```
Handle `ActionJob` types:
- `alert_show` -> `broadcaster.broadcastAlert(...)`
- `goal_update` -> `broadcaster.broadcastGoalUpdate(goalId, ...)`
- `counter_update` -> `broadcaster.broadcastCounterUpdate(counterId, ...)`
- `widget_state` -> `broadcaster.broadcastWidgetState(widgetId, ...)`

### 5.4 WebSocket Snapshot Replay (`src/server/ws-hub.ts`)
Keep existing `WsEnvelope` backward-compatible while supporting the three explicit overlay snapshot types:
- Add envelope message types:
  - `"overlay:alert"`
  - `"overlay:goal_update"`
  - `"overlay:counter_update"`
  - `"overlay:widget_state"`
- Store latest state in maps keyed by ID:
  - `goalSnapshots: Map<string, Record<string, unknown>>`
  - `counterSnapshots: Map<string, Record<string, unknown>>`
  - `widgetSnapshots: Map<string, Record<string, unknown>>`
- Add public methods:
  - `broadcastAlert(data)`
  - `broadcastGoalUpdate(goalId, data)` (stores latest + broadcasts)
  - `broadcastCounterUpdate(counterId, data)` (stores latest + broadcasts)
  - `broadcastWidgetState(widgetId, data)` (stores latest + broadcasts)
- **On client `connection` (open or reconnect):**
  1. Send existing `"snapshot"` envelope (`sessionId`, `connectionState`, `totals`).
  2. Replay every stored entry in `goalSnapshots` as `"overlay:goal_update"`.
  3. Replay every stored entry in `counterSnapshots` as `"overlay:counter_update"`.
  4. Replay every stored entry in `widgetSnapshots` as `"overlay:widget_state"`.

### 5.5 Browser-Source Overlays (`public/overlays/*.html`)
All four files must be **100% self-contained** (inline CSS + vanilla JS, **zero external URLs/CDNs/fonts**), transparent background for OBS Browser Source, auto-reconnecting `ws://${location.host}/ws`, and render safely using `textContent` (no raw `innerHTML` on viewer-supplied text to prevent XSS!).

1. `alerts.html`: Handles `"overlay:alert"` and live `"event"` frames; animated alert cards with TTL cleanup.
2. `goals.html`: Handles `"overlay:goal_update"` (replayed on connect + live) and fallback `"snapshot"` / `"event"` frames; renders progress bar(s).
3. `counters.html`: Handles `"overlay:counter_update"` (replayed on connect + live) and renders one or more labeled numeric counters (e.g., deaths, wins, streak, gifts).
4. `widgets.html`: Handles `"overlay:widget_state"` (replayed on connect + live) and renders active widget cards (title, value, status badge, visibility flag).

---

## 6. Edge Cases & Security Guardrails

- **XSS in Overlays:** Always insert viewer names, chat messages, and widget labels using `textContent`, never `innerHTML`.
- **Command Injection in TTS:** Never interpolate user text into a shell command string.
- **Path Traversal in Audio:** Reject any path resolving outside `assetsDir` or non-`.mp3`/`.wav` extensions.
- **No External Network Requests:** Zero `<link href="http...">`, `<script src="http...">`, or external image/font URLs inside `public/overlays/*.html`.
- **Queue Non-Blocking:** Audio/TTS failures (missing file, missing OS binary, blacklisted word, timeout) must resolve/return cleanly or report via error callback without deadlocking `ActionQueue`.
- **Multiple Goals/Counters/Widgets:** Key snapshots by `goalId`, `counterId`, and `widgetId` so updating one does not wipe out others.

---

## 7. Verification Checklist & Acceptance Criteria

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
   Expected: exit code `0`, compiled JS emitted under `dist/`.
3. **Existing Tests + Smoke Check:**
   - Run `npx tsx --test tests/*.test.ts` (confirm all Issue #02 tests still pass).
   - Verify with a local smoke check (using `127.0.0.1` + temp DB / ephemeral port):
     - All four overlays (`alerts.html`, `goals.html`, `counters.html`, `widgets.html`) return HTTP `200` and contain zero external `http://` / `https://` asset URLs.
     - Connecting a second WebSocket client after calling `broadcastGoalUpdate`, `broadcastCounterUpdate`, and `broadcastWidgetState` immediately receives the replayed `overlay:goal_update`, `overlay:counter_update`, and `overlay:widget_state` snapshots.
     - `renderTtsTemplate`, `scrubBlacklistedWords`, role filtering, and `resolveSafeAssetPath` (including path traversal rejection & extension check) behave as specified.

---

## 8. Required Report Back & Update Protocol

1. Concise summary of created/modified files.
2. Exact verification command outputs (pass/fail + any warnings).
3. Update [`AI_NOTES.md`](../AI_NOTES.md): change Issue #03 status to `Verified` or `In Review`, append date, actor, commands run, and summary notes.
4. Append a numbered `DEC-###` entry in [`docs/DECISIONS.md`](../docs/DECISIONS.md) for any OS-specific TTS binary or fallback decisions.

# Issue #07 — Presets & Profile Management (`weareTik` v0.2)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-007`, `DEC-009`, `DEC-011`, `DEC-017`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS APIs, zero external network calls)

---

## 1. Reference Sources & Authority Order
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`docs/challenge-specification.md`](../docs/challenge-specification.md) *(Section 3: Presets & Scene Bundles; note: Section 6 is not yet present in the spec file — use the HTTP/WS contracts defined below)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-004`, `DEC-007`, `DEC-009`, `DEC-017`)
4. [`issues/issue-07-presets-profiles.md`](./issue-07-presets-profiles.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Summary & Scope
Implement versioned preset and profile management for `weareTik` v0.2 so streamers can create, validate, export/import, list, and switch rule sets, overlay configurations, and goal/counter/widget snapshots without manually editing `config/rules.example.toml` or restarting the `127.0.0.1` daemon.

### Scoped File Ownership (Do Not Edit Outside Scope)
| File | Action | Responsibility |
| :--- | :--- | :--- |
| `config/presets/default.toml` | Create | Baseline preset exported from `v0.1.0-local` defaults (all P1 flags disabled). |
| `src/config/preset-manager.ts` | Create | `PresetManager`, `PresetBundle` schema/validator, discovery, export/import, atomic write-then-rename, atomic switch with rollback. |
| `src/config/load-config.ts` | Edit (Minimal) | Add `[features].presets` / `[integrations.presets]` (`enabled`, `presets_dir`, `active_preset`, `allow_runtime_switch`) with fail-closed defaults (`false`). |
| `src/server/http-server.ts` | Edit (Minimal) | Add `GET /api/presets`, `POST /api/presets/activate`, `POST /api/presets/import`, `GET /api/presets/:name/export` using optional callbacks (backward-compatible). |
| `src/server/ws-hub.ts` | Edit (Minimal) | Add `broadcastPresetChanged(presetName, snapshot)` pushing refreshed `overlay:goal_update`, `overlay:counter_update`, and `overlay:widget_state` snapshots on switch. |
| `tests/preset-manager.test.ts` | Create | Isolated unit/integration tests using temp `presets_dir` and `:memory:` SQLite in `beforeEach` (`DEC-011`). |
| `AI_NOTES.md` | Update | Issue #07 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for preset schema versioning or snapshot-restore trade-offs. |

---

## 3. Technical Requirements & Constraints

1. **Feature Gating (`DEC-009`, `DEC-017`):**
   - Honor `features.presetsEnabled` (default `false`) and `integrations.presets`:
     ```ts
     export interface PresetsIntegrationConfig {
       enabled: boolean;
       presetsDir: string;          // default: "./config/presets"
       activePreset: string;        // default: "default"
       allowRuntimeSwitch: boolean; // default: false
     }
     ```
   - When disabled (`!enabled` or `!allowRuntimeSwitch` on switch/import), HTTP endpoints return `403` (or `501` if handler not wired) and mutate nothing.
2. **Path Safety:**
   - Validate preset names against a strict slug pattern (`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`).
   - Reject `..`, path separators (`/`, `\`), null bytes, absolute paths, and symlinks (`fs.lstatSync` / `fs.realpathSync` containment check) escaping `presets_dir`.
3. **Atomic Switch & Rollback:**
   - Validate incoming `PresetBundle` completely **before** mutating active runtime rules or snapshots.
   - If validation or activation fails, keep the previous preset active and emit zero partial `RuleEngine`/`ActionQueue` mutations.
   - Use atomic write-then-rename (`.tmp` → `renameSync`) for `importPreset()`.
4. **Snapshot Sync:**
   - Support `snapshotPolicy`: `"preserve"` | `"restore"` | `"reset"`.
   - On preset switch, apply the policy to goals/counters/widgets and push refreshed `overlay:goal_update`, `overlay:counter_update`, and `overlay:widget_state` frames via `WsHub`.
5. **Local-First & Security:**
   - Reject any `featuresOverride` trying to disable loopback-only defaults (`allow_non_local`, host override).
   - Zero external network calls; keep HTTP/WS strictly on `127.0.0.1`.

---

## 4. `PresetBundle` Schema Contract
```ts
export type SnapshotPolicy = "preserve" | "restore" | "reset";

export interface PresetOverlaySnapshot {
  goals?: Record<string, Record<string, unknown>>;
  counters?: Record<string, Record<string, unknown>>;
  widgets?: Record<string, Record<string, unknown>>;
}

export interface PresetBundle {
  version: "1.0";
  name: string;
  description?: string;
  rules: Array<Record<string, unknown>>;
  overlay?: PresetOverlaySnapshot;
  featuresOverride?: Partial<{
    webhooksEnabled: boolean;
    keystrokesEnabled: boolean;
    obsEnabled: boolean;
    chatbotEnabled: boolean;
    songQueueEnabled: boolean;
  }>;
  snapshotPolicy: SnapshotPolicy;
}
```
Format support:
- On disk: `.toml` (using existing `smol-toml` dependency) and `.json`.
- HTTP import/export: JSON payload (with optional `?format=toml` on export if clean and minimal).

---

## 5. Step-by-Step Implementation Plan

### Stage 1: Baseline Fixture & Config Extension
1. Create `config/presets/default.toml` reflecting the `v0.1.0-local` baseline (version `"1.0"`, name `"default"`, `snapshot_policy = "preserve"`, all P1 flags disabled).
2. Extend `src/config/load-config.ts` with `features.presetsEnabled` (default `false`) and `integrations.presets` (`presetsDir`, `activePreset`, `allowRuntimeSwitch` — all fail-closed by default).

### Stage 2: `PresetManager` (`src/config/preset-manager.ts`)
1. Implement:
   - `listPresets(): string[]`
   - `loadPreset(name: string): PresetBundle`
   - `validatePreset(bundle: unknown): { ok: true; preset: PresetBundle } | { ok: false; errors: string[] }`
   - `exportPreset(name: string): PresetBundle`
   - `importPreset(bundle: unknown, options?: { overwrite?: boolean }): { imported: boolean; name?: string; errors?: string[] }`
   - `activatePreset(name: string): Promise<{ activated: boolean; activePreset: string; errors?: string[] }>`
   - `getActivePresetName(): string`
2. Enforce strict slug + `realpathSync` containment checks and atomic `.tmp` → `renameSync` writes.
3. Call optional `onActivate(preset)` hook inside `try / catch`; roll back active name on error without partial mutations.

### Stage 3: HTTP API & WebSocket Snapshot Sync
1. Add optional callbacks in `LocalHttpServerOptions`:
   - `onPresetsList`, `onPresetActivate`, `onPresetImport`, `onPresetExport`
2. Add routes in `src/server/http-server.ts`:
   - `GET /api/presets`
   - `POST /api/presets/activate` (`{ name }`)
   - `POST /api/presets/import` (`{ preset, overwrite? }`)
   - `GET /api/presets/:name/export`
   - Return `501` if callbacks aren't wired, `403` when disabled by feature flag, `400` on invalid slug/schema, `404` when missing.
3. Add `broadcastPresetChanged(presetName, overlaySnapshot, policy)` in `src/server/ws-hub.ts`:
   - `"reset"`: clears snapshot maps and broadcasts reset notification via `overlay:widget_state` (`widgetId: "_preset"`).
   - `"restore"`: replaces/merges stored goal/counter/widget snapshots and broadcasts each frame.
   - `"preserve"`: keeps existing snapshots and broadcasts active preset badge via `overlay:widget_state` (`widgetId: "_preset"`).

### Stage 4: Isolated Tests (`tests/preset-manager.test.ts`)
Use `fs.mkdtempSync` temp `presets_dir` and `new SqliteStore(":memory:")` in `beforeEach` (`DEC-011`):
- List, load, export round-trip (`default.toml` + imported JSON preset).
- Valid `activatePreset` updates active preset and triggers `WsHub` snapshot replay.
- Invalid schema on `importPreset` / `activatePreset` rolls back cleanly with zero mutation.
- Path traversal (`../evil`, absolute path, symlink escaping `presets_dir`) rejected.
- Disabled feature flag (`enabled = false` or `allowRuntimeSwitch = false`) returns `403` and performs zero mutation.
- `featuresOverride` cannot bypass `127.0.0.1` loopback policy.

---

## 6. Verification Checklist & Acceptance Criteria
- [ ] `npm run typecheck` passes (exit `0`).
- [ ] `npm run build` passes (exit `0`).
- [ ] `npm test` passes (all existing 25 tests + new `tests/preset-manager.test.ts`).
- [ ] Malformed presets and path-traversal attempts are rejected with zero mutation to active rules or SQLite state.
- [ ] Browser-source overlays receive refreshed snapshot frames after a preset switch without manual reload.
- [ ] Update [`AI_NOTES.md`](../AI_NOTES.md) (Issue #07 → `Verified`) and append `DEC-###` in [`docs/DECISIONS.md`](../docs/DECISIONS.md) for schema/snapshot-restore decisions.

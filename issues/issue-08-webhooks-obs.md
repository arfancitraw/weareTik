# Issue #08 — Outbound Webhooks & OBS WebSocket Control Actions (`weareTik` v0.2)

- **Status:** Draft (Ready for Implementation)
- **Owner:** Senior Programmer (Execution) / Orchestrator (Review)
- **Related Decisions:** `DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-014`, `DEC-017`, `DEC-018`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)
- **Cost Posture:** `$0 / Rp0` default (zero paid SaaS APIs, native `fetch` + `AbortController`)

> **Baseline Context (Building on Issue #04):**
> Basic fail-closed implementations of `src/actions/webhook.action.ts`, `src/actions/obs.action.ts`, and `src/config/load-config.ts` already landed in Issue #04 (`DEC-014`). Issue #08 hardens those adapters with correlation headers, jittered backoff, header redaction, `set_source_visibility` / `trigger_hotkey`, `obsPasswordEnv` validation, strict allowlist validation, and dedicated test suites (`tests/webhook.action.test.ts` & `tests/obs.action.test.ts`).

---

## 1. Reference Sources & Authority Order
1. [`CLAUDE.md`](../CLAUDE.md)
2. [`docs/challenge-specification.md`](../docs/challenge-specification.md) *(Section 3: Integrations & Controls, Section 4: Non-Goals & Security Boundaries)*
3. [`docs/DECISIONS.md`](../docs/DECISIONS.md) (`DEC-001`..`DEC-004`, `DEC-006`, `DEC-009`, `DEC-014`, `DEC-017`)
4. [`issues/issue-08-webhooks-obs.md`](./issue-08-webhooks-obs.md) *(this file)*
5. [`AI_NOTES.md`](../AI_NOTES.md)

---

## 2. Summary & Scoped File Ownership

### Scoped File Ownership (Do Not Edit Outside Scope)
| File | Action | Responsibility |
| :--- | :--- | :--- |
| `src/actions/webhook.action.ts` | Harden | Add correlation headers (`x-wearetik-job-id`, `x-wearetik-rule-id`), jittered backoff, header/token redaction helper, and `executeWebhookAction(job, options)` wrapper. |
| `src/actions/obs.action.ts` | Harden | Support `set_scene`, `set_source_visibility` (keeping `set_source_visible` alias), and allowlisted `trigger_hotkey`; structured timeout/auth/disconnect errors. |
| `src/config/load-config.ts` | Edit (Minimal) | Accept `[features].webhook` / `[features].obs_websocket` aliases, validate `webhookAllowedHosts` entries strictly, add `obsAllowedHotkeys` & `obsPasswordEnv` (env var reference only). |
| `tests/webhook.action.test.ts` | Create | Dedicated tests: disabled no-op, allowlist/scheme rejection, timeout abort, `5xx` retry with jitter vs `4xx` no-retry, header redaction, local mock HTTP server delivery. |
| `tests/obs.action.test.ts` | Create | Dedicated tests: disabled no-op, `set_scene`, `set_source_visibility`, `trigger_hotkey` allowlist, reconnect after drop, timeout & structured error handling. |
| `AI_NOTES.md` | Update | Issue #08 status & verification log only. |
| `docs/DECISIONS.md` | Update | Append new `DEC-###` for webhook/OBS hardening or allowlist/hotkey policy changes. |

---

## 3. Technical Requirements & Constraints

1. **Default-Off Feature Flags (`DEC-009`):**
   - Both `[features].webhook` / `webhooks_enabled` and `[features].obs_websocket` / `obs_enabled` remain `false` by default.
   - Disabled handlers return structured no-op results (`{ executed: false, reason: "feature_disabled" }`) without opening sockets or throwing errors.
2. **Webhook Security & Resilience (`src/actions/webhook.action.ts`):**
   - Exact host/origin allowlist check; reject unsafe schemes (`file:`, `gopher:`, etc.) and non-allowlisted targets.
   - Attach deterministic correlation headers:
     - `x-wearetik-job-id: job.jobId`
     - `x-wearetik-rule-id: job.ruleId`
   - Enforce per-request `AbortController` timeout.
   - Retry transient `5xx`/network errors with exponential backoff **+ jitter** (`0..25%`); never retry `4xx`.
   - Provide `redactHeaders(headers)` redacting `authorization`, `x-api-key`, `cookie`, `token`, and any `*secret*` header names before logging/error reporting.
   - Export `executeWebhookAction(job, options)` helper delegating to `WebhookActionHandler`.
3. **OBS WebSocket Control (`src/actions/obs.action.ts`):**
   - Commands: `set_scene`, `set_source_visibility` (and backward-compatible alias `set_source_visible`), and `trigger_hotkey` (gated by `allowedHotkeys`).
   - Extend `ObsClient` with optional `triggerHotkey?(hotkeyName: string): Promise<void>`.
   - Preserve lazy connect, reconnect-on-drop with backoff, and bounded operation timeouts so disconnects/auth failures never deadlock `ActionQueue` or crash the daemon.
4. **Config Validation (`src/config/load-config.ts`):**
   - Reject malformed entries in `webhook_allowed_hosts` (whitespace, scheme-only, invalid URL/host).
   - Add `obsAllowedHotkeys: string[]` (default `[]`) and `obsPasswordEnv: string` (default `""`, env var name only — never store plaintext passwords in TOML).
   - Missing optional OBS credentials must remain non-fatal while `obs_websocket = false`.

---

## 4. Verification Checklist & Acceptance Criteria
- [ ] `npm run typecheck` passes (exit `0`).
- [ ] `npm run build` passes (exit `0`).
- [ ] `npm test` passes (all existing 30 tests + new `tests/webhook.action.test.ts` and `tests/obs.action.test.ts`).
- [ ] Local mock HTTP server test verifies real `POST` delivery with `x-wearetik-job-id` and `x-wearetik-rule-id` headers on `127.0.0.1`.
- [ ] OBS reconnect-on-drop, `set_scene`, `set_source_visibility`, `trigger_hotkey` allowlist, and timeout handling verified offline.
- [ ] Update [`AI_NOTES.md`](../AI_NOTES.md) (Issue #08 → `Verified`) and append `DEC-###` in [`docs/DECISIONS.md`](../docs/DECISIONS.md).

# Issue #14 — Local Web Control Dashboard & Overlay `?hideStatus=1` (`weareTik` v0.4)

- **Status:** In Progress
- **Related Decisions:** `DEC-004`, `DEC-007`, `DEC-024`, `DEC-025`, `DEC-026`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Serve `/dashboard` and `/dashboard/*` (plus `/` → `/dashboard` redirect) and `GET /api/config/status` (read-only feature flags, zero secrets) in `src/server/http-server.ts` & `src/index.ts`.
2. Build zero-CDN, XSS-safe (`textContent` only) local control dashboard under `public/dashboard/` (`index.html`, `dashboard.css`, `dashboard.js`) with 5 tabs: Live & Feed, Presets & Queue, Overlays & Compat, Community, Integrations.
3. Add `?hideStatus=1` query param to `public/overlays/{alerts,goals,counters,widgets}.html` so streamers can hide the connection badge while connected.
4. Add isolated tests in `tests/dashboard.test.ts`.

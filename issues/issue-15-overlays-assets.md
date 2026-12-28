# Issue #15 — Additional Overlays (`last-events.html`, `subathon-timer.html`) & Local Audio Asset Picker (`GET /api/assets`)

- **Status:** In Progress
- **Related Decisions:** `DEC-007`, `DEC-026`, `DEC-027`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Add zero-CDN, XSS-safe overlays `public/overlays/last-events.html` (Last Follower / Last Gifter / Last Gift) and `public/overlays/subathon-timer.html` (countdown timer incremented by gifts/follows/subs and controllable via `overlay:widget_state`).
2. Add `GET /api/assets` in `src/server/http-server.ts` listing safe `.mp3`/`.wav` audio files under `public/assets/` (strict extension allowlist, no hidden/secret/DB files).
3. Add both new overlays to `public/dashboard/dashboard.js` overlay URL list.
4. Add isolated tests in `tests/overlays-and-assets.test.ts`.

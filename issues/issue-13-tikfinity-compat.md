# Issue #13 — TikFinity Drop-In Game Compatibility (`ws://127.0.0.1:21213/` & `%placeholder%` Webhooks)

- **Status:** In Progress
- **Related Decisions:** `DEC-009`, `DEC-021`, `DEC-024`, `DEC-025`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Create `src/integrations/tikfinity-compat.ws.ts`:
   - `TikFinityCompatWsServer` (default `enabled = false`, loopback `127.0.0.1`, default port `21213`, root path `/`).
   - `toTikFinityEvent(event)` translating canonical `LiveEvent` into TikFinity Desktop's flat JSON schema (`{ event, data }`).
   - `interpolateTikFinityPlaceholders(value, job)` supporting `%userId%`, `%username%`, `%nickname%`, `%profilePictureUrl%`, `%giftId%`, `%giftName%`, `%coins%`, `%repeatCount%`, `%comment%`, `%likeCount%`.
2. Support `%placeholder%` interpolation in `src/actions/webhook.action.ts` (`bodyTemplate` / `body`) and `src/actions/game-bridge.action.ts` (`command` / `args`).
3. Extend `src/config/load-config.ts`, `config/rules.example.toml`, and `src/index.ts` with fail-closed `tikfinity_compat` config and lifecycle wiring.
4. Add isolated tests in `tests/tikfinity-compat.test.ts`.

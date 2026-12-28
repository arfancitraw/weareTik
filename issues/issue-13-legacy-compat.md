# Issue #13 — Legacy WebSocket Game Compatibility (`ws://127.0.0.1:21213/` & `%placeholder%` Webhooks)

- **Status:** Verified
- **Related Decisions:** `DEC-009`, `DEC-021`, `DEC-024`, `DEC-025`
- **Target Runtime:** Node.js v22+ (LTS, ESM `NodeNext`) + TypeScript (`"strict": true`)

## Scope
1. Create `src/integrations/legacy-compat.ws.ts`:
   - `LegacyCompatWsServer` (default `enabled = false`, loopback `127.0.0.1`, default port `21213`, root path `/`).
   - `toLegacyCompatEvent(event)` translating canonical `LiveEvent` into the flat JSON schema (`{ event, data }`) used by existing desktop live-automation platforms.
   - `interpolateLegacyPlaceholders(value, job)` supporting `%userId%`, `%username%`, `%nickname%`, `%profilePictureUrl%`, `%giftId%`, `%giftName%`, `%coins%`, `%repeatCount%`, `%comment%`, `%likeCount%`.
2. Support `%placeholder%` interpolation in `src/actions/webhook.action.ts` (`bodyTemplate` / `body`) and `src/actions/game-bridge.action.ts` (`command` / `args`).
3. Extend `src/config/load-config.ts`, `config/rules.example.toml`, and `src/index.ts` with fail-closed `legacy_compat` config and lifecycle wiring.
4. Add isolated tests in `tests/legacy-compat.test.ts`.

# Console: the static app

Status: not yet built. F16 (`work-wolfpack-eEk0QZ7`) builds the foundation; F17 builds the system views. This page becomes the as-built record when F16 ships.

The console becomes a static app, split by system, that reaches the hub only through the SDK's `./browser` entry and `/v1`. It pairs with the hub, keeps its settings in hub prefs with a device cache, holds one SSE connection fanned out by topic, uses hash routes, shows connection and "as of" state when offline, and runs in two modes: hub-served and the desktop bundle with the direct path.

## Design

- [13. Console](../design/restructure/13-console.md): the target design (layout, data, static export, offline, modes).
- [Verification of 13](../design/restructure/verify/13.md): what the design assumed against the code at the time.
- [14. Plan](../design/restructure/14-plan.md): F16 and F17 scope, order and dependencies.

## As built

Not yet built.

## Modes

The new console path (`apps/console/static-shell` and `apps/console/src/{shared,systems}`) has two modes: **hub** (the static build served by the hub, against `/v1`) and **direct** (the desktop bundle, when workerd's origin answers a probe at runtime). `src/shared/modes.ts` `detectMode` makes the choice. The probe origin and path are settings (default path `/healthz`); outside the desktop bundle no probe is made, and a failed probe means hub mode. Direct mode passes the result to `createBrowserClient({ mode })`, which talks to `<origin>/direct` with the hub-signed `wpt1.` token it stored at pairing (decision 0062); workerd verifies it, so the console keeps no time window. `tests/shared/modes.test.ts` proves the shell's import graph reaches none of the retired modes.

Retired from the new path: relay, wolf-direct, hub-reads-only, mock, single-Mac and the direct-fallback overlay.

The old console runs until F18, so its direct-fallback code stays with two changes: it forwards the hub-signed token kept by `/api/pair` (httpOnly cookie; browsers paired earlier must re-pair once) to workerd's `/direct/v1` instead of the local token plus a 24-hour session window (`WOLFPACK_DIRECT_SESSION_TTL_H` is gone), and `getKbEntry` and `getKbGraph` are in its allowlist.

- **F16 stopped using** (the new shell imports none of them): `src/core/single-mac.ts`, `src/core/ui/hub-auth.ts`, `src/server/response-cache.ts`, `src/server/thread/relay-mode.ts`, the mode branches of `src/server/thread/console-client.ts`, and the SDK mock client.
- **F17 deletes:** `single-mac.ts`, `hub-auth.ts`, `response-cache.ts` with their components and tests, and the rest of `src/server`.
- **F16 deletes:** nothing.

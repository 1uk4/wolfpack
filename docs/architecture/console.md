# Console: the static app

Status: not yet built. F16 (`work-wolfpack-eEk0QZ7`) builds the foundation; F17 builds the system views. This page becomes the as-built record when F16 ships.

The console becomes a static app, split by system, that reaches the hub only through the SDK's `./browser` entry and `/v1`. It pairs with the hub, keeps its settings in hub prefs with a device cache, holds one SSE connection fanned out by topic, uses hash routes, shows connection and "as of" state when offline, and runs in two modes: hub-served and the desktop bundle with the direct path.

## Design

- [13. Console](../design/restructure/13-console.md): the target design (layout, data, static export, offline, modes).
- [Verification of 13](../design/restructure/verify/13.md): what the design assumed against the code at the time.
- [14. Plan](../design/restructure/14-plan.md): F16 and F17 scope, order and dependencies.

## As built

Not yet built.

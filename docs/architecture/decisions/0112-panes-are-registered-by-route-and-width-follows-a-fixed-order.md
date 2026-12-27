# 0112: Panes are registered by route; width follows a fixed order

Status: accepted (work-wolfpack-PDyusY2, F17e)

## Context

The shell must not know the page list. Each system already declares routes in its manifest (0061); panes need an icon, a size and a link rule from the same place.

## Decision

- **A route declares its pane.** `RouteDef` carries `icon`, `pane` (`{ width: { px } | { ratio }, min, max }`), `linkTarget` and `header` slots (`src/shared/manifest.ts`). The sidebar, the pane tabs and the header read these; no page list is hardcoded in the shell.
- **Width order, highest first** (`panes/width.ts`): the owner's drag, then the Settings override (hub setting `console.settings.paneWidths`, mirrored to `localStorage` key `wolfpack:pane-widths` so opening a pane needs no hub call), then the manifest `pane.width`, then 50% of the pane area.
- **Presets.** `WIDE` is ratio 0.5, min 320. `NARROW` is 320px (min 240, max 480), the width of the old right-hand panel; Memory uses it.
- The divider keeps each pane within its min/max px (`ratioWithin` in `panes/pane-host.tsx`); when the limits cannot all hold it falls back to a plain ratio clamp. Nothing guarantees the two panes' limits fit every area width.

## Consequences

- A new system gets a pane by adding a route; the shell changes nothing.
- The hub setting is the source; the localStorage mirror can lag until Settings next writes both.

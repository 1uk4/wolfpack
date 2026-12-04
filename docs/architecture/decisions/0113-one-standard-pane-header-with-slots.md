# 0113: One standard pane header with slots

Status: accepted (work-wolfpack-PDyusY2, F17e)

## Context

Each old page drew its own title bar and buttons. With panes, the controls (back, swap, full screen, close) must sit in the same place on every page.

## Decision

- **Fixed frame** (`panes/pane-header.tsx`). Left: back, the view icon, the title. Right end: swap sides, full screen, close. Swap, full screen and close are disabled with one pane.
- **Slots between them:** status (middle), actions (right, before the controls) and an optional second row. A slot nobody fills is not drawn.
- **Filled two ways:** the route's `header` declaration in the manifest, or `usePaneHeader` from inside the view; the hook wins per slot for that pane. The hook can also replace the title (a thread's name, a work item's title).
- **Phone:** the bar shrinks to the title, the first status item and a menu. The menu holds the actions, the pane controls and "Switch pane".

## Consequences

- A page never draws its own title bar or pane controls.
- Page-specific buttons go in the actions slot; on a phone they are one tap deeper.

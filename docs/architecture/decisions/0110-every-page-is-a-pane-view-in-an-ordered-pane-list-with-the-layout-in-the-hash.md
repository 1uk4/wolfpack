# 0110: Every page is a pane view in an ordered pane list; the layout lives in the hash

Status: accepted (work-wolfpack-PDyusY2, F17e)

## Context

The old console showed one page plus a right-hand sidebar panel. The owner wants two pages side by side (a thread next to a work item, the graph next to Memory), a layout that survives a reload and can be shared as a link, and the same screens on a phone.

## Decision

- **Every page is a pane view.** The shell renders an ordered list of panes (`src/shared/panes/layout.ts`); each pane holds one route. The list is capped at `MAX_PANES = 2`. Layout code works on a list, not on "left" and "right", so a third pane needs a change to the constant and the width rules, not a rewrite.
- **The whole layout is in the hash** (`panes/url.ts`). One pane stays the plain route, `#/path?q`. Several panes are `#/~p=<enc>~<enc>&r=<ratio>&f=<full pane>&o=<focused pane>`; each route is percent-encoded with `~` also encoded, so `~`, `&` and `=` inside a route split nothing. A legacy single-route hash decodes the same way.
- **Back stacks are per pane and outside the URL.** `backInPane` pops that pane's own stack; browser back/forward restores the whole layout.
- **History writes** (`panes/pane-context.tsx`, the only file that commits layouts): navigate, open in the other pane, a link click, close, swap and full screen use `pushState`; back, focus changes, ratio drags, a view or the pair gate writing a plain hash (it navigates the focused pane) and the first-run write of the initial layout use `replaceState`. A browser back/forward traversal restores the layout from the hash and writes no history entry.
- **Pane ids are in-memory and stable** while the page is open, so a pane keeps its view state when the other pane changes or the panes swap.
- **Last layout per browser** is stored in `localStorage` (`wolfpack.layout.v1`, `panes/store.ts`). An empty hash restores it; on first run (nothing stored) the layout is chat full screen.
- **Phone** shows one pane (the focused one) with a toggle to switch to the other.

## Consequences

- A link to any layout is a copy of the address bar.
- Per-pane back stacks mean browser back does not step through navigation inside a pane; it restores layouts.
- When a hash or the stored layout is read, routes that do not start with `/` are dropped and only the first `MAX_PANES` are kept; if none is left the next source is used (hash, then stored layout, then chat). Nothing checks a route against the manifests at that point.

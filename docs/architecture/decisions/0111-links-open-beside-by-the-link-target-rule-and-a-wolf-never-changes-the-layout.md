# 0111: Links open beside by the link-target rule; a wolf never changes the layout

Status: accepted (work-wolfpack-PDyusY2, F17e)

## Context

With two panes, every link needs a rule for where it opens, and the floating chat bar needs a rule for which thread it talks to. A wolf must not rearrange the owner's screen.

## Decision

- **Link target.** A link clicked in a page opens where that page's route says: `RouteDef.linkTarget` (`"other"` or `"self"`, `src/shared/manifest.ts`). When the route sets none, a link to another system opens in the other pane and a link within the same system opens in the same pane (`panes/pane-context.tsx`). With one pane, "other" opens a second pane.
- **`show_view` is a chat card only.** A wolf calling `show_view` produces a card in the thread; the owner's click opens it beside. A wolf never opens, closes, swaps or resizes a pane.
- **The floating bar attaches to a thread by pane** (`panes/bar-thread.ts`, owner decision 3 Dec): the thread in the most recently focused pane; failing that, the thread in the other pane; failing that, the last attached thread stays. The last attachment is kept per device under the old bar's key.
- **Cards opened from the bar** open beside, by the same rule.

## Consequences

- The layout only changes by an owner action: a click, a drag or a typed address.
- Focusing a non-thread pane does not detach the bar; it falls back to the other pane's thread, then to the last one.

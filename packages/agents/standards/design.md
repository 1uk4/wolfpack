# Console design guide

Applies to every screen in `apps/console`. Keep it short; the owner edits it.
Goal: agents stop repeating the same UX mistakes. **Every new owner UI correction is added here as a rule, in the same commit that fixes it.**

Values live in `apps/console/src/shared/theme/tokens.css`; parts live in `apps/console/src/shared/ui`. The look is the old console's (git ref `wolf/1uk4`). Port it, don't redesign it.

## Rules

1. **Width.** Fill the container on desktop. Only long reading text is capped at about 72ch. Exceptions: the Settings page keeps its approved mock-up column (720px, centred), and the Usage page its own (1040px). Check every screen at 390 and 1440. Colour exception: the Settings sidebar tiles keep the inline hex colours ported from the same mock-up (macOS-style icon squares); they are allowlisted in `check-ui.allow.json`.
2. **Touch targets.** 44px on a phone (`--hit`), but the visible control stays compact: slider thumb 14px, track 4px. Use the hit-area trick, not bigger controls.
3. **One row style per control type.** Label and value on one line, the control below.
4. **Hierarchy** is a header plus indent. Children don't repeat the parent's identity. Show names, not icons alone.
5. **Lists show active items only.** Archived and done items go behind an explicit toggle.
6. **Never swallow a failed load.** Show an error state with Retry (`StateBlock`).
7. **Busy means motion.** Anything busy shows `WorkingShimmer` (a light band over the logo and the "working…" text). A static "working" is a bug. The graph is the exception and keeps its own cue. While the window is not focused, motion holds still to save power and resumes on focus; text and events keep updating.
8. **Pages and panels load with `PageLoader`** (the logo draws itself, then fills).
9. **An icon inside a container is centred at about 60%** of its diameter. Wolf marks use the wolf's colour.
10. **Progress on a thread** is a ring like the graph's `drawProgressRing`.
11. **Dark only, tokens only, lucide only.** No hard-coded colours (`text-neutral-500`, `text-red-600`), sizes, z-index or durations: use the tokens.
12. **Write new console UI fresh.** Reuse the old console's values (see the appendix), not its files.
13. **Settings follow the owner's mental model.** Group by what the owner wants to do; hide debug knobs.
14. **Motion respects the Motion setting** (Settings > General, default on, overrides the OS reduced-motion flag). Use `--motion-*` tokens and check the setting before animating in JS.
14a. **No glow or pulse by default** (owner, 23 Dec). The sidebar's load rings and graphs have neither. Three exceptions: the thread header's figures and its details (owner, 1 Jan) keep the soft glow of the accepted preview; the Usage page (owner, 30 Dec) keeps the glow and entrance motion of its approved mock-up, under the Motion and reduced-motion rules; and the Loops page (owner, 24 Dec) may move subtly for live state only (a running dot pulses, a waiting dot breathes, the timeline's now-marker moves), under the same Motion and reduced-motion rules.
15. **Panels and sheets attach to the edge they open from and never float.** A desktop side panel is docked: full height, flush to the right edge, the page's surface, one left border, and a header row as tall as the page header (`--header-h`) so the divider line is continuous. A phone sheet is anchored to the bottom edge: full width, rounded top corners only, a grabber, a backdrop, and it slides up on the motion tokens. No gaps, no floating boxes, no shadow cards. When a panel is a set of views (Knowledge, Memory, Activity), the segmented tab row is its header: it replaces the title text, sits in the header row on desktop and in a fixed row under the sheet title on a phone (the body alone scrolls, 44px targets). A phone sheet with tabs is 70dvh, so the page stays visible behind it.
16. **Message blocks are tinted.** The owner's YOU block and thread/subagent message blocks use `MESSAGE_BLOCK` (message-block.ts): a 10% `--primary` mix over `--card` (`color-mix`) plus a `border-primary/40` left bar. `--card` alone equals the page in dark, so never use it bare for a block that must stand out. No shadow, border box or rounded card.
17. **A confirm label never reads like the button it replaces** (owner, 25 Dec). It says "Confirm:" and what will happen ("Confirm: update 3 machines"); names go in the title.
18. **A button that sends something cannot send it twice** (owner, 25 Dec). A double click neither confirms nor sends again, and while the work runs the button shows a spinning loader, reads "Updating…" (or its own verb) and is disabled, in every place that offers the same action.
25. **Sidebar rows are plain and quiet** (owner, 1 Jan). A helper is one unboxed line with a bot icon; a thread has a second line only when there is something to say. An empty drop target (the Den) shows only while something is dragged to it.
26. **A row that reports a failure can be dismissed in place** (owner). It carries its own X, and dismissing it opens nothing.
27. **The sidebar footer shows one short word about updates** (owner). Details live on the Pack page.
28. **A details box fits its content** (owner, 1 Jan). It never scrolls sideways, and long text cuts off with the full text on hover.

## Build a screen

| Need | Use (`shared/ui`) |
|---|---|
| Page | `PageHeader`, then sections; `Tabs` for sub-sections; `Filters` on a phone |
| Section | a heading plus indented rows, `List` |
| Row | `Row` (title, detail, status, actions); label and value on a line, control below |
| Controls | `Button`, `ConfirmButton` for destructive actions, `Chip` for status; sliders/switches/selects from the port map |
| Panel / sheet | `sheet.tsx`, `side-panel.tsx`; z from `Z` / `--z-*` |
| States | `PageLoader` (loading), `empty-page` (empty), `StateBlock` with Retry (error) |
| Busy | `WorkingShimmer`; progress ring for threads |
| Sizing | spacing, type, row and control tokens only |

## Tokens (tokens.css)

Spacing `--space-1..8` (4px steps); type `--text-xs..3xl` with line heights; `--row-h`, `--control-h*`, `--hit`; `--z-*` mirror `z-layers.ts`; `--motion-*` and `--ease-*`.

## Appendix: port map

New console UI is written fresh; do not copy files from the old console.

| Old path | Class | Do | Target `shared/ui` | Replaces in new console |
|---|---|---|---|---|
| ui/button.tsx, button-group.tsx | MIT | copy | button, button-group | `Button` in page.tsx |
| ui/input.tsx, separator.tsx, collapsible.tsx | MIT | copy | input, separator, collapsible | ad hoc inputs in form.tsx |
| ui/tooltip.tsx | MIT | copy | tooltip | hint.tsx title attrs |
| ui/busy-button.tsx, use-busy-action.ts | c | copy | busy-button | ad hoc disabled-while-saving buttons |
| ui/long-press.ts | c | copy | long-press (exists) | none |
| ui/hint.tsx, glyph-mark.tsx | a | rewrite | hint, glyph-mark | hint.tsx |
| states/states.tsx | c | copy | states (loading, empty, error) | `StateBlock` |
| ai-elements/shimmer.tsx | a | rewrite | working-shimmer | static "working" labels |
| shell/braille-spinner.tsx | b | rewrite | page-loader (draw-on) | braille-spinner.tsx |
| shell/wolfpack-mark.tsx | c | copy | wolfpack-mark (exists) | none |
| thread/thread-skeleton.tsx | c | copy | skeleton | loading text |
| shell/panel-host.tsx | c (the brief said rewrite, so confirm with the owner) | copy | panel | panels built per page |
| shell/overlay-shell.tsx | c | copy | overlay | ad hoc overlays |
| shell/menu-shell.tsx, top-bar.tsx | a | rewrite | menu, top-bar | ad hoc menus |
| settings/controls.tsx (rows, switch, slider, select) | a | rewrite | setting-row, switch, slider, select | one row style per control |
| settings/model-menu.tsx, appearance.tsx | a | rewrite | select / settings sections | none |
| settings/thread-color-picker.tsx | c | copy | colour-picker | none |
| chat-bar/bar-settings.tsx | c | copy | settings sheet pattern | `Filters` in page.tsx partly |
| work/work-badges.tsx | c | copy | badge, status-dot | `Chip` tones |
| work/work-id-chip.tsx | c | copy | work-id-chip (exists) | none |
| thread/turn-timer.tsx, tool-row.tsx | c | copy | timer, tool-row | none |
| thread/subagent-strip.tsx, feature-progress.tsx | c | copy | progress ring, strip | none |
| thread/thinking-block.tsx, update-banner | a | rewrite | collapsible block, banner | none |
| ai-elements/message.tsx, reasoning.tsx, shell/sidebar.tsx | b | rewrite | already in `shared/ui` or the shell | none |
| ask/card-fields/* | c | copy | form fields | form.tsx |
| pack/pack-health.tsx, pack-machines.tsx, pack-keys.tsx | c | copy | `Row` lists | page.tsx `Row` |

Counts: 23 copy, 13 rewrite (rows can group several files). Not found in the old console: standalone slider, switch, select, badge or status-dot files; they sit inside `settings/controls.tsx` and `work-badges.tsx`.

UI guard: `pnpm --filter @wolfpack/console check:ui` (warn only, in CI) flags raw colours, raw range/select/switch, `max-w-*` and `z-[N]` outside `shared/ui`; new UI code must not add offenders (`apps/console/scripts/check-ui.allow.json` may only shrink).

## Safe areas (phone)
- Every modal, sheet, drawer and full-screen surface respects the device safe areas. Use the shared utilities `pt-safe`, `pb-safe`, `px-safe` (or `max(<gap>, var(--safe-left))` for side gaps), never raw `env(safe-area-inset-*)`.
- A header with a close or back control clears the top inset. A bottom bar, footer or composer clears the bottom inset. Left and right insets apply in landscape.
- Backdrops may cover the full screen; mark a pure backdrop `data-safe-backdrop`.
- `check-ui` flags `fixed inset-0`, `h-screen`, `h-dvh` or `100vh` in a file that uses none of these.
16. **One row per wolf in the chat bar thread menu.** The wolf avatar with its status dot and the wolf name is the home-thread row; no separate header, no house icon, no "home" or "online" words (muted "offline" only when offline). Feature threads indent under it. The left sidebar has no online dots and never the word "online": an online wolf row shows two counts (feature threads, running sub-agents) and, with machines off, its machine's CPU ring; offline shows the red "Offline" label.
17. **No "Questions waiting" strip, sheet or modal.** A waiting questionnaire or card is shown only by a count badge: on the minimized round chat button, and (expanded) on a question icon in the bar's top row (`Open questions (N)`). The owner taps it to open the questionnaire inline; collapsed, the badge remains. A new card never expands the bar, opens a sheet or modal, or takes focus.
18. **A wolf's main thread is named after the wolf, never "Home".** Wherever a home thread is listed or labelled (Workspaces rail, change sets, pickers), show the wolf's name; the word "Home" is not shown to the owner.
19. **Pages follow their container's width, not the viewport.** A page can render in a side-by-side pane, full width or on a phone, so layout changes use Tailwind container queries (`@container` on the page root, `@md:`, `@2xl:`, `@4xl:`), never `md:`/`lg:` for page layout. Nothing overflows sideways or is clipped at any pane width; long content scrolls inside its own box. In a narrowing table the name and assignee keep their space; other columns hide (header with cells) or move under the name.
20. **The floating chat bar is a solid card at every width; on phone it floats above the tab bar (`--tab-bar-h`); the docked bar stays flush.**
21. **A wolf's colour tint must read at a glance.** Wolf-tinted surfaces (the composer, wolf cards) use the accent at 14% alpha in dark and 12% in light (`wolf-color.ts`); fainter tints were too subtle to tell wolves apart.
22. **A row's action buttons sit on the same row as its title** (owner, 27 Dec). A loop entry in Needs you shows its title and age on the left, and Open thread and Clear on the right, at every width. The title wraps to two lines before it is cut off; an error goes on its own line below.
23. **A side panel never opens itself over the content** (owner, 28 Dec). In a pane too narrow to dock it (under 900px) the thread panel stays closed until the owner opens it, takes no focus on load, and opening it there does not change the remembered docked state.
24. **Code in a thread** (owner). Every code block fills the message column (in a list, up to its right edge) and scrolls long lines inside itself; a user's bubble stays fitted; no line of code is left uncoloured while it streams.

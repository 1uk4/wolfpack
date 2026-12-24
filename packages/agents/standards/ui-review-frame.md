# UI review frame standard: before/after screenshots in a frame

This standard applies to all console UI work. It is how the owner judges a visual change. It extends `verify-ui.md`, which covers slots, pairing and the 1440/390 check.

Sub-agents have no browser, so the orchestrator or feature thread does this itself. Never use port 3230.

## 1. When
- Any change the owner has to judge visually: spacing, colour, layout, new controls.
- Do it before reporting the change done. Do it again after every follow-up tweak, before shipping.

## 2. Get a slot and pair
1. Run `wolfpack preview slot get <worktree> --json`. It returns the port and URL (3231 or 3232).
2. There are only three slots. If all are taken, free one you own with `wolfpack preview slot release <port>`, run from a neutral directory such as `/tmp`. Never free a slot that belongs to another feature thread.
3. When a slot moves to another worktree, the browser's earlier pairing is rejected, so pair again every time:
   - run `wolfpack preview slot pair <port> --print-url`;
   - `browser_goto` the `#/pair?code=…` URL it prints.
4. If the Pair page still shows "no longer signed in", `browser_fill` the code into the first input and click Pair.

## 3. Before shots first
Take the "before" shots before the worker's commit lands, or from a slot that doesn't have the change yet.

## 4. Find the element, then measure it
- Wait 4–5 s after `browser_goto` for the thread to load: `await new Promise(r => setTimeout(r, 4000))`.
- Transcripts use a stick-to-bottom scroller, so `scrollIntoView` doesn't work there. Scroll by hand in `browser_eval`:
  1. Locate the element, by its label text or by a class fragment such as `[class*="my-0.5"]`.
  2. Walk up to the nearest ancestor whose `overflowY` is `auto` or `scroll` and whose `scrollHeight > clientHeight`.
  3. Set `scroller.scrollTop += el.getBoundingClientRect().top - 250`.
- In the same eval, read the computed values. These numbers are the evidence; the picture alone isn't:
  - `getBoundingClientRect().height`;
  - the gaps between rows;
  - `getComputedStyle(el).backgroundColor`;
  - `getComputedStyle(el, '::before').height`.

## 5. Shoot at both widths
1. Take `browser_screenshot` at 1440, the default.
2. Take it again with `width: 390` for the phone. The tab stays at that width until you change it.
3. Read each PNG back with `read` and check it really shows the change.
4. To open a popover such as a picker, click its trigger first. Use `aria-label` or `button:has-text("…")` selectors.

## 6. Copy the shots out
- Screenshots are deleted when the browser closes.
- Copy each one to `<wolf home>/frames/<topic>/`, for example `before-1440.png` and `after-390.png`.

## 7. Build one frame page
- Write `<wolf home>/frames/<topic>.html` with a short Python script.
- The script base64-encodes each PNG into `<img src="data:image/png;base64,…">`. Relative image paths may not load in the viewer.
- Layout:
  - a title with the work id;
  - one line saying what changed, for example "10% --primary mixed into --card";
  - one row per view, with Before and After side by side, using `img{max-width:100%}`.
- Say so if a before and an after show different content, for example a different message.
- Show it with `show_view({kind: "frame", wolf: "<own name>", path: "<topic>.html", objectId: "<topic>", title: "<one or two words>"})`. Don't pin frames.

## 8. Report
- Name the frame.
- Give the measured numbers: heights, gaps, colours.
- Give the slot pair line `wolfpack run preview -- slot pair <port>` and the pairing URL, so the owner can try it live.
- If the owner has to choose, for example a tint strength, raise an `ask` with one question. Each option's trade-off refers to the frame.
- After any follow-up tweak, recheck it in the browser before shipping.

## 9. Gotchas
- If the page shows "Reconnecting to the hub", the transcript may render empty. Wait, or check the computed style through `browser_eval` instead.
- A `browser_eval` that hangs for 30 s closes the tab. The next call opens a fresh one, which may need pairing again.

## 10. Script: one command for sections 5–7
`node scripts/ui-review/shots.mjs --before <url> --after <url> --path <route> --out <frame.html> [--title <text>] [--auth-file <file>]`
- Shoots both URLs at 1440x900 and 390x844 and writes one frame with base64 images, Before and After per view.
- Auth: env `UI_REVIEW_TOKEN` or `--auth-file`, sent as a bearer header, never printed. Set `CHROME_PATH` if no browser is found.
- You still pair slots (section 2) and measure elements (section 4) yourself.

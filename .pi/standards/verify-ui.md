# UI check standard

Applies to every change a user can see in `apps/console`, whoever makes it.
Design rules (width, sizes, states, motion) are in `packages/agents/standards/design.md`.
Goal: each thread checks its own worktree in its own browser tab, and never disturbs the owner's preview or another thread.

## 1. When
- Check a visible console change in a browser before you report it done. Typecheck and tests don't show layout.
- Subagents have no browser tools. The thread that owns the work does the check, or the brief says who does.

## 2. Get a slot for your own worktree
- `wolfpack run preview -- slot get <worktree> --json` returns `{url, port, ...}`. `<worktree>` is a name or directory, matched like `wolfpack run preview -- <name>`.
- A slot is a private `next dev static-shell` of that worktree's console (the static UI, rebuilt on edit), behind a small proxy on the slot port that sends `/v1` and `/healthz` to the Mac's hub (token added if the browser has none). Slots use ports 3231 and up, at most 3 at once.
- Running `get` again for the same worktree reuses the slot and keeps it alive. A slot stops by itself after 20 idle minutes.
- The worktree needs `apps/console/node_modules` and built workspace packages, or `get` refuses. Run `pnpm install` / `pnpm build:packages` in the worktree first (nothing is built for you).
- The home checkout is refused: its console already runs on 3230. Use a feature worktree.
- If both slots are taken, `get` refuses and lists them. Wait and retry later. Never release another thread's slot.
- If `get --json` returns `noToken: true`, put the `tokenSetup` lines verbatim in an `ask` to the owner. Never ask for a token or code in chat, and never write `~/.wolfpack/preview/hub-token` yourself.

## 3. Check it in your own tab
- Each thread has its own tab, so threads don't interfere.
- A static-shell slot (the new console) opens on `#/pair`. Sign your tab in with `wolfpack run preview -- slot pair <port> --print-url` and pass the URL it prints (`http://127.0.0.1:<port>/#/pair?code=...`) to `browser_goto`. The code is single-use and the page redeems it itself; still use the URL only there, and never repeat it in a note, reply, commit or another command.
- An old `next dev` slot signs itself in.
- Never paste, print or ask for tokens.
- Take screenshots with `browser_screenshot` and read `browser_console` for errors. A short burst of 401s just before sign-in completes is expected.
- Check desktop width (the browser's default viewport is 1280x800) and mobile width, 390px. Also check 1440px: a layout must fill its container on desktop. No arbitrary narrow `max-w` on list or page content (reading text excepted).
- For 390px, call `browser_goto` with `width: 390` (height defaults to 844), then `browser_screenshot`. `browser_screenshot` also takes `width`/`height` to resize before shooting. It resizes only your thread's tab and sticks until you change it or call `browser_close`, so pass `width: 1280` to go back to desktop. The result line `Viewport: 390x844` confirms the size.
- Look at the 390px screenshot and confirm the mobile layout shows, not just that the page loaded.
- The wolf browser cannot stream a `fetch()` response body: every streaming `fetch()` (SSE over fetch, for example `/api/activity/stream`) fails at once with `net::ERR_FAILED` / `TypeError: Failed to fetch`, even for routes that work. `EventSource` streams work. Check a fetch-based stream with `curl -N` against the slot instead, and leave the in-browser check to the owner.
- Measure timing (switches, paints, scroll) with one `browser_eval` per step: the eval does the step, awaits it inside the call (under the 30s eval limit) and returns the numbers. Never leave a script looping in the page and poll it with `sleep`: between tool calls the tab counts as backgrounded, and Chrome throttles its timers down to about once a minute, so a 2.5s wait inside the page takes close to a minute.

## 3a. Debug data: how it behaves, not how it looks
Use it when a change touches what the console asks for, how fast it answers, what it costs while idle, or what survives a lost
or slow connection. It records times, sizes and counts, never text. Details: `packages/debug/README.md`.
- On your slot (look only, change nothing on the real pack): use the console, then read `curl -s http://127.0.0.1:<port>/__debug/report`. The page is `/__debug/page`, the raw run `/__debug/run`. It has console records only.
- On a throwaway stack (made-up data, scripted model): `node packages/devtools/src/debug/run.mjs serve` to click through it, or `check --size 10x --save <dir>` to measure.
- Conditions make it hard: `check --slow-hub 300`, `--slow-cpu 4`, `--drop-events 5` and the others in `packages/devtools/src/debug/conditions/`. Only `check` applies them.
- A verdict needs 3 saved runs on a quiet host: `run.mjs rules <dir>`, or `rules <before> --after <after>` around a change; `run.mjs page <dir>` shows them.
- Report verdicts as they read: `not proven` is not a pass. The limits are starting limits (`packages/debug/src/rules/limits.ts`); don't change one to turn a verdict.
- One heavy job at a time on a small host: build first, then run.

## 4. Report
- When the owner judges the look, show before/after shots in a frame per `packages/agents/standards/ui-review-frame.md`.
- Include the screenshots, the slot URL `http://127.0.0.1:<port>`, and the line `wolfpack run preview -- slot pair <port>`. The owner runs it once per port to open the same slot in his own browser.
- Say that the slot idles out after 20 minutes and that `wolfpack run preview -- slot get <worktree>` restarts it.

## 5. Release
- When you're done: `wolfpack run preview -- slot release <port>`. Release only your own slot.

## 6. Never
- Touch port 3230: the owner's preview, a launchd service.
- Run `wolfpack run preview -- off`, `restart` or `switch`, or `launchctl` on preview services.
- Kill next or node processes by name.
- Release or reuse another thread's slot.
- Switch 3230 to your worktree unless the owner explicitly asks to see something there.
- Run `packages/devtools/src/preview/runtime-preview*.test.ts`, or any test that touches real processes, while the owner's preview runs, unless the test file stubs process lookup and kill.

## 7. Pre-ship UI checklist
Applies when the work touched `apps/console`, or a task title names the console. Before you report it done or ship it, in your report, say in one line each that you checked it (or why you skipped it):
- Phone, 390px: no sideways scroll, the composer is visible.
- Light and dark theme both look right.
- Tap targets are at least 44px.
- Loading, empty and error states each show something sensible.
- No stale state after an action (the screen updates without a reload).
- Copy reads plainly; icons come from `lucide-react` only.
- Sibling surfaces (other pages or panels with the same pattern) got the same fix.

# 0114: Frame data seam, one stream per thread, one source per CSS token

Status: accepted (work-wolfpack-PDyusY2, F17e)

## Context

The frame (shell, sidebar, chat bar, pane header) needs thread lists, presence, needs-you, updates and prefs. F17f moves reads to React Query. A pane and the floating bar can show the same thread at once.

## Decision

- **Frame data goes through one file.** Frame components read data only through `src/shared/shell/frame-data.ts` (`useFrameThreads`, `useFramePresence`, `useFrameNeedsYou`, `useFrameThreadApi`, `useFrameComposerDeps`, `useFrameWolfPrefs`, `useFrameThreadActions`, `useFrameUpdates` and others). The hooks wrap today's loaders. F17f's switch to React Query changes this file and nothing else.
- **One session per thread.** The thread system's `session-registry.ts` keeps one `ThreadSession` per (api, thread id), shared by every view of that thread. It is ref-counted: the stream starts with the first holder and closes when the last releases. The bar and a pane on the same thread share it. Per-consumer state (the composer's refusal callback) stays out of the shared session.
- **One source per CSS token.** Colour variables are defined only in `src/shared/theme/tokens.css`, imported by `static-shell/app/globals.css`. Light is the base; dark follows the device unless `html[data-theme]` says otherwise. The shell layout sets `data-theme="dark"`, so dark is the default until light mode ships; Settings changes it through `applyThemePreference`.

## Consequences

- Reading frame data through `frame-data.ts` is a convention; no lint rule enforces it.
- Two views of one thread do not double the stream or show different state.
- Changing a colour means editing `tokens.css` only.

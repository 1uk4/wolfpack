# @wolfpack/kb-read

The read side of the KB: pure functions only (no fs, network or HubError). Imports only `@wolfpack/kb-core` / kb-store.

- `match.ts`: match thresholds, token/shingle similarity, match label rule.
- `revisions.ts`: revision-log directory name and retention defaults.
- `usage-window.ts`: day bucketing and the 30-day read window.

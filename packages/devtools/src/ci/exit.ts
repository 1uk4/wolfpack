/** Exit codes shared by every `ci` subcommand; the unattended nightly agent branches on them. */
export const EXIT = {
  ok: 0,
  error: 1,
  usage: 2,
  /** not reproduced, or still failing */
  notReproduced: 3,
  /** weakened or stale proof */
  weakProof: 4,
  openPr: 5,
  leftover: 6,
  /** `flake scan` could not read some CI logs */
  unreadLogs: 7,
  busy: 75,
  outOfTime: 124,
} as const;

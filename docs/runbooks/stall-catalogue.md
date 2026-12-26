# Chat stall catalogue, 2026-11-01 to 2026-12-12

Work item: work-wolfpack-gQv7HGa (catalogue task work-wolfpack-bGlg5pq).
Counts are a snapshot taken before the fixes in this feature.
A stall is any stretch where the owner sees a thread "working" or waiting with no visible progress, or a turn that ends without a reply.

## Sources and coverage

| Source | Coverage | Notes |
|---|---|---|
| Mac `den/logs/wolfd.log` (wolfd 1uk4) | 2026-10-28 → now, no rotation | 125k lines |
| Mac `logs/stack.log` (launchd stdout of workerd + wolfd) | whole window | most `[workerd]` lines carry no timestamp; times are approximate |
| Mac `den/session.sqlite` (transcripts) | whole window | owner reports, turn stop reasons, card answers |
| sfo-01 `journalctl -u hubd` | 2026-11-01 → now | 13.6k lines; no version lines |
| sfo-01 `journalctl -u workerd-wolves` | 2026-11-02 → now | 8.6k lines |
| sfo-01 `journalctl -u wolfd@hal` | 2026-11-06 → now | 4k lines |

Log strings the counts match: the workerd wake and network lines are now `[workerd] wake: checking hub link` and `[workerd] network: checking hub link` (from `packages/workerd/src/core/run.ts`); the counted `wake: reconnecting` and `network: reconnecting` lines are the older wording, so grep for both.

The sfo-01 boot changed on 2026-11-03 03:14 UTC (about 8 s gap). The journals contain no version lines, so causes are tied to releases from the deploy history, not from the logs.

## Causes, ranked

| # | Cause | Process | Count | Window | Owner sees | Status |
|---|---|---|---|---|---|---|
| 1 | Mac link drops: the Mac sleeps or its network changes, the hub hears no heartbeat for 30 s and drops the link; workerd reconnects on wake | workerd (Mac) ↔ hubd | 821 hub drops; 1,408 workerd `wake: reconnecting`, 119 `network: reconnecting`, 63 `hub silent past the dead-after window` | all window; peaks 11-16, 11-23, 12-07 | thread freezes until reconnect, events lost or replayed | open. Fixed by this feature: work-wolfpack-Er13VAo (wake and network change check the link and reconnect early) |
| 2 | hubd event-loop stalls (6–23 s) and watchdog kills | hubd (sfo-01) | 110 stalls, 13 watchdog SIGKILL + restart | 11-10 → 12-12; clusters 11-25, 12-03, 12-09 | everything hub-backed stops: relay, Work API, KB; restart drops every link | open; blocking work not yet identified (curator sweep suspected) |
| 3 | Hub-slow timeouts seen by clients (a consequence of 2) | wolfd, workerd → hubd | 416 Mac activity-publish timeouts (3 s cap), 69 Mac `hub events: terminated`; on sfo-01 59 publish, 39 pack-sync, 17 kb-sync timeouts, 10 events terminated | 11-21 → 12-12, rising 12-07 → 12-11 | slow tool calls that touch the hub; stale live map | open |
| 4 | Relay thread client closed: `thread client stalled (N bytes queued); closing it` (relay.ts writeSub, limit 256 KiB) | hubd relay | 252 (113 to mac-1uk4, 139 to sfo-01-wolves) | 12-09 → 12-12 (17 on 12-12) | a thread's live stream stops; it resumes by cursor | open; backlog is a near-constant 287–321 KB (max 386 KB), so a fixed payload, not load. Fixed by this feature: work-wolfpack-h45fTJ3 (relay `stallBytes`) |
| 5 | Silent model turns killed by wolfd's stall watchdog (120 s) | wolfd (subagents) | 10 watchdog lines, 2 given up after a second kill; 39 aborted subagent turns | 12-01, 12-08 (watchdog); aborts all window | sub-agent goes quiet for 2 min, then resumes or dies | mitigated (resume once) |
| 6 | Provider errors and limits in chat | provider | 22 out-of-credits / usage limit, 10 max turns, 5 idle timeouts, 66 aborts without message | clusters 11-24, 11-26 | turn ends with an error or nothing | open (not a code fault) |
| 7 | Long tool calls with no progress shown (hung test run, test queue wait) | tool / test queue | 2–4 owner reports | 11-02, 11-09 | thread "working" for many minutes, 0% CPU | partly addressed by the test queue; no timeout |
| 8 | Turn ends with no reply after a tool result | harness | 30 empty `stop` turns (11-06 → 11-11), none after; 1 on 12-12 ("No response requested." on the home thread, Fable per-thread model) | 11-06 → 11-11, 12-12 | turn ends silently | fixed 11-10 for the then-built-in provider (`withDroppedCallNet`, `isEmptyAck`); the 12-12 case bypassed that net (no `END TURN` log for it). Fixed by this feature: work-wolfpack-xPxEQt7 (the then-built-in provider only; the direct anthropic provider is not wrapped) |
| 9 | Sub-agent result lost because the parent thread was gone | wolfd | 22 | 11-27 → 12-11 | sub-agent work never reported | open, minor |
| 10 | Card answer with no following turn | wolfd / provider | 3 of 1,378 card answers | 11-11, 11-23, 11-30 | answered card, nothing happens | closed (kb-wolfpack-yYHh2H2) |

Not stalls but noise in the same logs: wolfd restarts on the Mac (166; bursts 11-13, 11-25, 12-09), workspace 404 on 12-09 and 12-10 (turns ran without workspace instructions), seven hubd start failures from the retired Dewey wolf's mount, the capArgs loop (no log signature after the 11-10 fix), compaction (no evidence).

## The owner's own reports

Owner reports since 2026-11-01 of a stuck or hanging thread: 12, plus 6 "silent stretch" system notices (12-01, 12-08; class 5).

| Date (UTC) | Class | Evidence |
|---|---|---|
| 11-02 00:59, 02:22, 17:50 | unexplained | owner reported a stall; last turn ended `stop` |
| 11-09 23:12, 23:13 | long tool call (test run) | bash `tsx --test` hung 18 min at 0% CPU; queue wait |
| 11-28 00:49 | Mac link down | wake + network reconnect nearby; owner reported a stalled save |
| 11-28 01:31, 11-30 01:25, 12-03 02:13 | unexplained | last turn ended normally; 11-30 and 12-03 sit next to activity-publish timeouts |
| 12-12 ~16:4x | turn ended with no reply | assistant text "No response requested."; owner reported a stall |

Most owner reports follow a turn that had already ended normally, with no error, abort, restart or watchdog nearby. The owner could not tell "done" from "stuck". That is itself a cause: the console gives no signal that distinguishes a live turn, a stalled stream and a finished turn. Fixed by this feature: work-wolfpack-M0DgdUA (console stall notice).

## Top three to fix

1. **Stall visibility in the console** (done: work-wolfpack-M0DgdUA) (covers 1, 2, 4, 5, 7 and the unexplained reports): show within seconds when a thread's stream has gone quiet, the hub link is down, or the turn has ended, instead of a silent "working" shimmer (`apps/console/src/shared/ui/working-shimmer.tsx` has no timeout today).
2. **Relay thread-client close** (4; done: work-wolfpack-h45fTJ3): find what fills the fixed ~300 KB backlog and stop the close/resume loop, e.g. by not counting a replay or snapshot against `stallBytes`, or by chunking it.
3. **hubd event-loop stalls** (2, 3): identify the blocking work near a stall (curator tick timings, Work API reads) and yield or move it.

Close behind: the Mac link (1) fast reconnect on wake is done (work-wolfpack-Er13VAo); the empty-reply guard (8) now covers the built-in provider (work-wolfpack-xPxEQt7), while the direct anthropic provider is still unwrapped.

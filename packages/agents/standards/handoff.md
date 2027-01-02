# Handoff standard

Applies to home (the orchestrator) when it passes a feature to its own thread, and to the feature thread that receives it.
Goal: the work item is the channel. The plan on it is the brief, so nothing important lives only in a chat.

## 1. Feature thread or sub-agent
- Hand off to a feature thread (`thread_open`) when the work is a multi-task feature. Such work needs its own `feat/` branch and worktree, and a long-running conversation with the owner.
- Delegate to a sub-agent when it is one bounded task with a clear done-when. Do not open a thread for it.
- Groom first with the owner in home. Hand off only after the plan is agreed.
- `thread_open` takes only a feature work item in this wolf's domains, and only from home. It refuses a task or an unknown kind.

## 2. The plan before handoff
The feature work item holds, before `thread_open`:
- Goal: what the owner gets, in one or two sentences.
- Decisions taken: what was agreed while grooming, and why.
- Tasks: one child task per piece, each with success criteria.
- Constraints: files or areas not to touch, standards that apply, dependencies.
- Done when: how the owner will check the whole feature.
- Open questions: what is still undecided, so the thread asks instead of guessing.

## 3. Handing off
- Call `thread_open(workId)`. It raises a Hand off / Cancel row for the owner and ends the turn.
- After a yes the thread is opened for you and a message says so; don't call `thread_open` again. After a no, don't ask again. If opening fails, the row stays with the reason and the owner can answer it again.
- The thread opens on its own branch and worktree and gets a short pointer to the work item. Do not paste the plan into the pointer or a message; the thread reads it with `task_query`.
- A reused thread (the feature already has one) gets the pointer again: steered into its running turn if busy, a new turn if idle. A repeat call interrupts a working thread. The result says `created` or `reused`, and `pointer accepted` or `not accepted`.
- If refused, fix the work item (kind, plan, success criteria) and retry.
- `threads_list` shows the feature threads.
- Follow-ups go through notes on the work item. A note does not wake the thread; it sees the note on its next `task_query`.
- To reach the thread now, home calls `thread_message(workId, text)`: no card. An idle thread starts a turn, a busy one has it steered in without interruption; a closed (graduated) thread refuses it. Keep it short; plans and decisions still go in notes.
- A feature's working document may carry a line `branch-base: <ref>` (or its initiative's): the thread's branch is then cut from `origin/<ref>` instead of the home branch. A fetch failure fails the handoff. If the Work API cannot be read at handoff, the thread is cut from the home branch and the handoff result says so ("branch-base not read: <reason>; using home branch"). Reusing an existing worktree or branch keeps its original base; the line is not re-read.
- A line `autoship: tasks` turns on auto-ship for the feature thread when it is first handed off. The line affects that thread only; the owner can still flip it in the composer. The line is in the feature's own document, else its initiative's.
  - With auto-ship on, `task_done` in that thread ships without the owner card. No line = the card, as before.
  - The line is read once, at the first hand-off (when the worktree is made).
  - Removing the line later does not turn auto-ship off. Adding it later does not turn it on: toggle it in the thread's composer.
  - `thread_review` and `threads_list` show `autoship tasks` when it is on.

## 4. Reviewing
- `thread_review(workId)` is home-only. Use it when the owner asks how a feature is going. It returns the tasks, notes, Record, the thread's status and last reply, and open asks (the owner's unanswered questions).
- Do not poll. No periodic reviews; the owner asks, or the thread reports with `report_home`.

## 5. What the feature thread keeps current
- Task stages as work moves.
- Every task you create under the feature names its blockers with `dependsOn` (or none); when the plan changes, fix the links with `task_link`.
- A note for every decision that changes or adds to the plan.
- The Record, so `thread_review` and the next reader see the true state.
- Open questions go to the owner in the thread, then into a note once answered.
- Milestones (a task shipped, ready for review, blocked) go to home with `report_home(text)`.
  - It steers a short report, prefixed "Report from <workId>: ", into the home thread that handed the feature off.
  - It also writes the same text as a note. Notes alone never wake home.
- End of feature: when `task_done` ships the last open task of the feature, the thread gets a turn. The merge target is the feature's `branch-base`, else the home branch; `thread_review` shows it as `merges into`. The turn tells the thread to:
  1. Push its branch.
  2. Open a PR with `gh pr create --base <merge target>`.
  3. Spawn one reviewer subagent on the PR.
  4. Once CI is green, merge the PR with `node scripts/merge-green.mjs <pr> --expect-base <merge target>`. The script prints `Merging #<pr> (<head> → <base>)` and waits for CI. It refuses on a red CI, a private term or a `stable` base.
  5. `task_note` the PR URL and branch on the feature.
  6. Call `report_home` with the PR URL, naming the target ("Merged #<n> into <merge target>").
  7. Then call `task_graduate(<featureId>)` once.
- The `task_graduate` card asks the owner to graduate when the PR is merged; it never graduates by itself. The thread does not call it again unless asked.
  - If the owner cancels or says no, the feature stays open and the thread keeps working.
  - Home may offer the same feature when asking "anything to graduate?" or reporting "merged #n". A request already pending is reused, not filed twice.
- After these steps, `thread_review` shows the branch, the last commit and the PR URL (read from the notes).
- The thread merges its own PR into the working branch with `scripts/merge-green.mjs`, and never into `stable`: the owner merges releases to `stable`. The thread never graduates the feature on its own.

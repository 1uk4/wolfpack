/**
 * Hand-off rows (work-wolfpack-YW5sCN5): one owner row on the home thread per feature `thread_open` asked about, kept in
 * `<den>/handoff-rows.json` so a restart raises it again. The owner's yes opens the thread in the background; the outcome
 * reaches the home thread as a notice, which stays on file until the thread has taken it. A yes opens only what the row
 * showed; a row that was being opened when wolfd stopped is settled from what the thread shows now.
 */
import type { Card, CardAnswers, SubmitAck, ThreadAutonomy, ThreadSummary } from "@wolfpack/protocol";
import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import { HttpError } from "../http-error.js";
import { withHandoffRowMarker } from "../threads/thread-message-marker.js";
import { validateAnswers } from "./cards.js";
import { openRowStore } from "./row-store.js";

/** What the server offers the tools; set late (the tools are installed before the server exists). */
export interface HandoffPreview {
  /** `branch-base:` ref; absent: the thread is cut from the home branch. */
  baseRef?: string;
  /** `autoship: tasks` is set on the feature: applied when the thread gets its worktree. */
  autoship: boolean;
  /** The autonomy the thread will have: a new thread's default, an existing one's own setting. */
  autonomy: ThreadAutonomy;
  /** The thread already exists, with or without its own worktree. Absent: it is new. */
  thread?: "bare" | "worktree";
  /** Why a directive could not be read (the hand-off then uses today's defaults). */
  notice?: string;
}

/** What the thread may do at this level (task_done's card, and who merges at end of feature). */
const MAY: Record<ThreadAutonomy, string> = {
  ask: "Each task ships only after the owner's yes on a card; the owner merges the pull request",
  "auto-ship": "Tasks ship without a card; the owner merges the pull request",
  "hands-off": "Tasks ship without a card; the thread merges its own pull request on green CI",
};
const WHERE = {
  new: "Opens its own thread and worktree.",
  bare: "Uses its existing thread and gives it a worktree.",
  worktree: "Uses its existing thread and worktree.",
};

/** The two facts the owner confirms: where the branch is cut from and what the thread does on its own. */
const handoffFacts = (p: HandoffPreview): string[] => {
  const from = p.baseRef ? `origin/${p.baseRef}` : "the home branch";
  return [p.thread === "worktree" ? `Keeps its branch, cut from ${from}` : `Branch from ${from}`, MAY[p.autonomy]];
};

/** How every hand-off's first message to this feature's thread begins. */
const handoffOpening = (workId: string): string => `You've been handed off ${workId} from home.`;

/** The first message of a handed-off thread: a pointer, the brief is the plan on the work item. */
export const handoffPointer = (workId: string, preview: HandoffPreview): string =>
  `${handoffOpening(workId)} Read the plan with task_query {id: "${workId}"} and start working; keep the tasks, notes, stages and the Record current. ${handoffFacts(preview).join(". ")}.`;

/** What the home thread is told once the thread is open. It starts "Handed off", which the activity tap reads. */
export const handedOffText = (workId: string, r: ThreadSummary & { created: boolean }): string =>
  `Handed off ${workId}: thread ${r.id}, branch ${r.workspace?.branch ?? "(none)"}, ${r.created ? "created" : "reused"}, pointer ${r.handoff?.accepted ? "accepted" : "not accepted"}. It works on its own; do not poll.${r.handoff?.notice ? `\n${r.handoff.notice}` : ""}`;

const RETRY = "or check the wolf's log if it keeps failing.";
/** Why the owner's last yes did not (yet) end with a running thread. Shown on the row as written. */
const WHY = {
  failed: `Could not open the thread. Nothing was handed off. Answer again to retry, ${RETRY}`,
  made: `The thread was made, but it did not get its first message. Answer again to send it to that same thread, ${RETRY}`,
  existed: `The thread already existed and has not received this message. Answer again to send it, ${RETRY}`,
  earlier: `The thread has an earlier hand-off, but not this message. Answer again to send it, ${RETRY}`,
  again:
    "The thread already has this message from before. It is not known whether this try sent it again. Answer again to send it once more, or Cancel to leave it as it is.",
  unknown: "It is not known whether the thread received this message. Check the thread before you answer again.",
  restartedBefore: "The wolf restarted before the thread was opened. Answer again to open it.",
  restartedMade: "The wolf restarted after the thread was made but before it got its first message. Answer again to send it to that same thread.",
  restartedExisted: "The wolf restarted before the thread got this message. The thread already existed. Answer again to send it.",
  changed: "This changed since you were asked, so nothing was opened. Check it and answer again.",
  unchecked: "Could not check the work item, so nothing was opened. Answer again to retry.",
  slow: "Opening the thread is taking longer than expected. It may still finish; you will be told if it does.",
};
const OPEN_TIMEOUT_MS = 5 * 60_000;
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** The work item as it is now. `ok: false` with `gone` means there is no such item; without it, it could not be read. */
export type HandoffItem = { ok: true; title: string; kind?: string; domain: string; finished?: boolean } | { ok: false; message: string; gone?: boolean };
/** The feature's thread: not there, there without the text, there with it (read, held or queued), closed, or unreadable. */
export type HandoffState = "none" | "exists" | "started" | "closed" | "unknown";

/** What the card shows under its question: the first message, the facts and any notice. */
const rowText = (workId: string, preview: HandoffPreview): string =>
  [
    handoffPointer(workId, preview),
    "",
    WHERE[preview.thread ?? "new"],
    ...handoffFacts(preview).map((f) => `- ${f}`),
    ...(preview.notice ? [`- ${preview.notice}`] : []),
  ].join("\n");

interface Row {
  callId: string;
  workId: string;
  title: string;
  /** What the card shows: the first message, the facts and any notice. */
  text: string;
  raisedAt: string;
  /** Why the last yes did not open the thread. */
  error?: string;
  /** A yes is being acted on. Saved before anything is opened, so a restart knows to look. */
  opening?: boolean;
  /** What the thread showed when the yes came: did it exist, have an earlier hand-off, have this very message? */
  before?: { exists: boolean; handedOff: boolean; same: boolean };
  /** Decided, and the home thread has not been told yet: the notice to give it. */
  tell?: string;
}

/** The home thread as the rows use it. */
export interface HandoffHome {
  raiseClassifierCard(callId: string, card: Card, raisedAt?: string): void;
  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void;
  hasUserMessage(start: string, end: string): boolean;
  submit(text: string, whenBusy: "followUp", refs: [], opts: { origin: "system" }): Promise<unknown>;
}

/** What opening needs: the same calls the tools' host offers. */
interface HandoffOpener {
  item(workId: string): Promise<HandoffItem>;
  handoffState(workId: string, needle: string): HandoffState;
  handoffPreview(workId: string): Promise<HandoffPreview>;
  /** The feature's thread and its branch (`(none)` as in handedOffText when it has none); undefined when there is no thread to name. */
  handoffThread(workId: string): Promise<{ id: string; branch?: string } | undefined>;
  /** \`approved\`: cut the thread from what the owner saw instead of reading it again. */
  open(workId: string, firstPrompt: string, openerThreadId: string, approved?: HandoffPreview): Promise<ThreadSummary & { created: boolean }>;
}

export interface HandoffRows {
  /** Raise the row for a feature; false when it already has a live one. */
  ask(workId: string, title: string, preview: HandoffPreview): boolean;
  owns(callId: string): boolean;
  /** The owner answered, or (without `answers`) skipped, a row. A yes returns before the thread is open. */
  answer(callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck>;
  /** After the home thread is attached: raise the undecided rows again and deliver notices a restart interrupted. */
  restore(): void;
  /** Stop the pending retries and time limits. */
  close(): void;
}

const isRow = (r: unknown): r is Row => {
  const v = r as Partial<Row> | null;
  return (
    [v?.callId, v?.workId, v?.title, v?.text, v?.raisedAt].every((x) => typeof x === "string") &&
    (v!.error === undefined || typeof v!.error === "string") &&
    (v!.tell === undefined || typeof v!.tell === "string")
  );
};

export function createHandoffRows(d: {
  den: string | undefined;
  homeId: string;
  home: () => HandoffHome;
  opener: () => HandoffOpener;
  /** Why this item can no longer be handed off; undefined when it can. */
  refusal: (workId: string, item: Extract<HandoffItem, { ok: true }>) => string | undefined;
  /** The thread is open (the activity graph). */
  opened: (workId: string, message: string) => void;
  onError: (e: unknown) => void;
  openTimeoutMs?: number;
  retryMs?: number;
}): HandoffRows {
  const store = openRowStore({ den: d.den, name: "handoff-rows.json", label: "hand-off rows", isRow, onError: d.onError });
  let rows = store.rows;
  const save = () => store.save(rows);
  /** Rows that show "opening". */
  const opening = new Set<string>();
  /** Rows whose open has not returned, which may be longer than they show "opening". */
  const running = new Set<string>();
  const telling = new Set<string>();
  /** Rows waiting on git to name their thread: no answer is taken meanwhile. */
  const settling = new Set<string>();
  /** Time limits and notice retries, by call id. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  const later = (callId: string, ms: number, fn: () => void): void => {
    clearTimeout(timers.get(callId));
    if (closed) return;
    const timer = setTimeout(fn, ms);
    timer.unref();
    timers.set(callId, timer);
  };

  const cardOf = (r: Row): Card => ({
    ...confirmCard({
      tool: "thread_open",
      title: "Hand off",
      question: `Hand off ${r.workId} ${r.title} to its thread?`,
      description: r.text,
      confirmLabel: "Hand off",
      rejectLabel: "Cancel",
    }),
    meta: {
      row: "handoff",
      workId: r.workId,
      title: r.title,
      text: r.text,
      ...(opening.has(r.callId) ? { state: "opening" } : {}),
      ...(r.error ? { error: r.error } : {}),
    },
  });
  const raise = (r: Row) => d.home().raiseClassifierCard(r.callId, cardOf(r), r.raisedAt);

  const forget = (callId: string): void => {
    rows = rows.filter((r) => r.callId !== callId);
    save();
  };
  const tell = (r: Row, delay = d.retryMs ?? RETRY_MS): void => {
    if (telling.has(r.callId)) return;
    // A crash after the thread took it and before the row was forgotten: the marker is in its history.
    const [start, end] = [r.tell!.split(" ", 2).join(" "), r.tell!.slice(r.tell!.lastIndexOf("\n") + 1)];
    if (d.home().hasUserMessage(start, end)) return forget(r.callId);
    telling.add(r.callId);
    d.home()
      .submit(r.tell!, "followUp", [], { origin: "system" })
      .then(() => forget(r.callId))
      .catch((e) => {
        d.onError(e);
        later(r.callId, delay, () => tell(r, Math.min(delay * 2, RETRY_MAX_MS)));
      })
      .finally(() => telling.delete(r.callId));
  };
  /** The row is decided: it is on file as a notice before anything else can throw, then the card goes and home is told. */
  const decide = (r: Row, outcome: "opened" | "declined" | "dropped", said: string, how: "answered" | "skipped" = "answered"): void => {
    opening.delete(r.callId);
    clearTimeout(timers.get(r.callId));
    delete r.error;
    delete r.opening;
    r.tell = withHandoffRowMarker(said, r.callId, r.workId, outcome);
    save();
    try {
      d.home().closeClassifierCard(r.callId, how);
    } catch (e) {
      d.onError(e);
    }
    tell(r);
  };
  const opened = (r: Row, said: string): void => {
    decide(r, "opened", `${said}\nDo not call thread_open again for it.`);
    d.opened(r.workId, said);
  };
  const drop = (r: Row, why: string): void => decide(r, "dropped", `${r.workId} was not handed off: ${why} Do not ask again unless that changes.`);
  /** The row waits for another yes, and says why. */
  const stay = (r: Row, why: string): void => {
    opening.delete(r.callId);
    clearTimeout(timers.get(r.callId));
    delete r.opening;
    r.error = why;
    save();
    raise(r);
  };
  const pointerOf = (r: Row): string => r.text.split("\n", 1)[0]!;
  const stateOf = (r: Row, needle = pointerOf(r)): HandoffState => d.opener().handoffState(r.workId, needle);
  const before = (r: Row): Row["before"] => {
    const earlier = stateOf(r, handoffOpening(r.workId));
    return { exists: earlier !== "none", handedOff: earlier === "started", same: stateOf(r) === "started" };
  };
  /** A row left waiting shows the thread as it is now (it may have been made meanwhile), so the next yes compares with that. */
  const refresh = async (r: Row): Promise<void> => {
    const text = rowText(r.workId, await d.opener().handoffPreview(r.workId));
    if (r.tell !== undefined || r.opening || text === r.text) return;
    r.text = text;
    save();
    raise(r);
  };

  /** The pointer is in the thread though opening it failed: the same sentence as handedOffText when the thread can be named. */
  const uncleanText = async (r: Row): Promise<string> => {
    const t = await d
      .opener()
      .handoffThread(r.workId)
      .catch((e) => void d.onError(e));
    if (!t || !r.before)
      return `Handed off ${r.workId}: its thread has the pointer, though opening it did not finish cleanly. It works on its own; do not poll.`;
    const how = r.before.exists ? "reused" : "created";
    return `Handed off ${r.workId}: thread ${t.id}, branch ${t.branch ?? "(none)"}, ${how}, pointer accepted. Opening it did not finish cleanly. It works on its own; do not poll.`;
  };

  /** After an open that threw, or one a restart cut short: act on what the thread shows. */
  const settle = async (r: Row, restarted: boolean, e?: unknown): Promise<void> => {
    const state = stateOf(r);
    if (state === "closed" || (e instanceof HttpError && e.code === "thread_closed")) return drop(r, "its thread is closed.");
    if (state === "started" && !r.before?.same) {
      // The only wait here: claim the row, so no answer lands on it meanwhile.
      settling.add(r.callId);
      try {
        return opened(r, await uncleanText(r));
      } finally {
        settling.delete(r.callId);
      }
    }
    const why = (): string => {
      if (state === "unknown") return WHY.unknown;
      if (state === "started") return WHY.again;
      if (state === "none") return restarted ? WHY.restartedBefore : WHY.failed;
      if (r.before?.handedOff) return WHY.earlier;
      if (r.before?.exists) return restarted ? WHY.restartedExisted : WHY.existed;
      return restarted ? WHY.restartedMade : WHY.made;
    };
    stay(r, why());
    void refresh(r).catch(d.onError);
  };

  const open = async (r: Row): Promise<void> => {
    try {
      const opener = d.opener();
      const item = await opener.item(r.workId);
      if (!item.ok && item.gone) return drop(r, "there is no such work item any more.");
      if (!item.ok || item.kind === undefined) return stay(r, WHY.unchecked);
      const refused = d.refusal(r.workId, item);
      if (refused) return drop(r, refused);
      const preview = await opener.handoffPreview(r.workId);
      const text = rowText(r.workId, preview);
      if (text !== r.text || item.title !== r.title) {
        Object.assign(r, { text, title: item.title });
        return stay(r, WHY.changed);
      }
      const res = await opener.open(r.workId, pointerOf(r), d.homeId, preview);
      opened(r, handedOffText(r.workId, res));
    } catch (e) {
      d.onError(e);
      // Already decided (something after the decision threw): the card must not come back.
      if (r.tell === undefined) await settle(r, false, e);
    }
  };

  const declined = (r: Row): string => {
    const state = stateOf(r);
    const what = {
      none: "Nothing was opened.",
      exists:
        stateOf(r, handoffOpening(r.workId)) === "started"
          ? "Its thread has an earlier hand-off; this answer sends nothing."
          : "Its thread exists but has not received this hand-off message; this answer sends nothing.",
      started: "Its thread already has this message; this answer sends nothing.",
      unknown: "It is not known whether its thread received this hand-off; this answer sends nothing.",
      closed: "Its thread is closed; nothing was sent to it.",
    }[state];
    return `The owner declined the hand-off of ${r.workId}. ${what} Do not ask again unless they bring it up.`;
  };

  return {
    ask(workId, title, preview) {
      if (rows.some((r) => r.workId === workId && r.tell === undefined)) return false;
      const text = rowText(workId, preview);
      const r = { callId: `handoff-${workId}-${Date.now()}`, workId, title, text, raisedAt: new Date().toISOString() };
      rows.push(r);
      save();
      raise(r);
      return true;
    },
    owns: (callId) => rows.some((r) => r.callId === callId && r.tell === undefined),
    async answer(callId, answers, tool) {
      const r = rows.find((x) => x.callId === callId && x.tell === undefined);
      if (!r) throw new HttpError("not_found", `card ${callId}`);
      if (tool !== undefined && tool !== "thread_open")
        throw new HttpError("invalid_request", `card ${callId} was raised by "thread_open", not "${tool}"; the card is still pending`);
      const bad = answers && validateAnswers(cardOf(r), answers);
      if (bad) throw new HttpError("invalid_request", bad);
      // Synchronous from here to the claim: the first answer wins.
      if (opening.has(callId) || settling.has(callId)) throw new HttpError("conflict", `the thread for ${r.workId} is already being opened`);
      if ((answers?.confirm as { value?: unknown } | undefined)?.value === true) {
        const resumed = running.has(callId); // past its time limit: wait for the same open, never start a second
        if (!resumed) r.before = before(r);
        opening.add(callId);
        r.opening = true;
        delete r.error;
        save();
        raise(r);
        later(callId, d.openTimeoutMs ?? OPEN_TIMEOUT_MS, () => {
          opening.delete(callId);
          r.error = WHY.slow;
          save();
          raise(r);
        });
        if (!resumed) {
          running.add(callId);
          void open(r)
            .catch(d.onError)
            .finally(() => running.delete(callId));
        }
      } else {
        if (running.has(callId)) throw new HttpError("conflict", `the thread for ${r.workId} is still being opened; it cannot be cancelled now`);
        decide(r, "declined", declined(r), answers ? "answered" : "skipped");
      }
      return { messageId: `card-${callId}`, disposition: "queued" };
    },
    restore() {
      for (const r of [...rows]) {
        try {
          if (r.tell !== undefined) tell(r);
          else if (r.opening) void settle(r, true).catch(d.onError);
          else raise(r);
        } catch (e) {
          d.onError(e);
        }
      }
    },
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}

/**
 * Hand-off rows (work-wolfpack-YW5sCN5): one owner row on the home thread per feature `thread_open` asked about, kept in
 * `<den>/handoff-rows.json` so a restart raises it again. The owner's yes opens the thread in the background; the outcome
 * reaches the home thread as a notice, which stays on file until the thread has taken it.
 */
import type { Card, CardAnswers, SubmitAck, ThreadSummary } from "@wolfpack/protocol";
import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import { HttpError } from "../http-error.js";
import { withHandoffRowMarker } from "../threads/thread-message-marker.js";
import { validateAnswers } from "./cards.js";
import { openRowStore } from "./row-store.js";

/** What the server offers the tools; set late (the tools are installed before the server exists). */
export interface HandoffPreview {
  /** `branch-base:` ref; absent: the thread is cut from the home branch. */
  baseRef?: string;
  /** `autoship: tasks` is set: task_done ships without the owner card. */
  autoship: boolean;
  /** Why a directive could not be read (the hand-off then uses today's defaults). */
  notice?: string;
}

/** The two facts the owner confirms: where the branch is cut from and whether tasks ship on their own. */
const handoffFacts = (p: HandoffPreview): string[] => [
  p.baseRef ? `Branch from origin/${p.baseRef}` : "Branch from the home branch",
  p.autoship ? "Auto-ship tasks: ON (from the feature body)" : "Auto-ship tasks: off (card per task)",
];

/** The first message of a handed-off thread: a pointer, the brief is the plan on the work item. */
export const handoffPointer = (workId: string, preview: HandoffPreview): string =>
  `You've been handed off ${workId} from home. Read the plan with task_query {id: "${workId}"} and start working; keep the tasks, notes, stages and the Record current. ${handoffFacts(preview).join(". ")}.`;

/** What the home thread is told once the thread is open. It starts "Handed off", which the activity tap reads. */
export const handedOffText = (workId: string, r: ThreadSummary & { created: boolean }): string =>
  `Handed off ${workId}: thread ${r.id}, branch ${r.workspace?.branch ?? "(none)"}, ${r.created ? "created" : "reused"}, pointer ${r.handoff?.accepted ? "accepted" : "not accepted"}. It works on its own; do not poll.${r.handoff?.notice ? `\n${r.handoff.notice}` : ""}`;

const OPEN_FAILED = "Could not open the thread. Nothing was handed off. Answer again to retry, or check the wolf's log if it keeps failing.";

interface Row {
  callId: string;
  workId: string;
  title: string;
  /** What the card shows: the first message, the facts and any notice. */
  text: string;
  raisedAt: string;
  /** Why the last yes did not open the thread. */
  error?: string;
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
  handoffPreview(workId: string): Promise<HandoffPreview>;
  open(workId: string, firstPrompt: string, openerThreadId: string): Promise<ThreadSummary & { created: boolean }>;
}

export interface HandoffRows {
  /** Raise the row for a feature; false when it already has a live one. */
  ask(workId: string, title: string, preview: HandoffPreview): boolean;
  owns(callId: string): boolean;
  /** The owner answered, or (without `answers`) skipped, a row. A yes returns before the thread is open. */
  answer(callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck>;
  /** After the home thread is attached: raise the undecided rows again and deliver notices a restart interrupted. */
  restore(): void;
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
  /** The thread is open (the activity graph). */
  opened: (workId: string, message: string) => void;
  onError: (e: unknown) => void;
}): HandoffRows {
  const store = openRowStore({ den: d.den, name: "handoff-rows.json", label: "hand-off rows", isRow, onError: d.onError });
  let rows = store.rows;
  const save = () => store.save(rows);
  /** Rows whose thread is being opened now. Not on file: after a restart the owner is asked again. */
  const opening = new Set<string>();
  const telling = new Set<string>();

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
  const tell = (r: Row): void => {
    if (telling.has(r.callId)) return;
    // A crash after the thread took it and before the row was forgotten: the marker is in its history.
    const [start, end] = [r.tell!.split(" ", 2).join(" "), r.tell!.slice(r.tell!.lastIndexOf("\n") + 1)];
    if (d.home().hasUserMessage(start, end)) return forget(r.callId);
    telling.add(r.callId);
    d.home()
      .submit(r.tell!, "followUp", [], { origin: "system" })
      .then(() => forget(r.callId))
      .catch(d.onError)
      .finally(() => telling.delete(r.callId));
  };
  const decide = (r: Row, outcome: "opened" | "declined", said: string): void => {
    delete r.error;
    r.tell = withHandoffRowMarker(said, r.callId, r.workId, outcome);
    save();
  };

  const open = async (r: Row): Promise<void> => {
    try {
      const opener = d.opener();
      const preview = await opener.handoffPreview(r.workId);
      const res = await opener.open(r.workId, handoffPointer(r.workId, preview), d.homeId);
      const said = handedOffText(r.workId, res);
      opening.delete(r.callId);
      decide(r, "opened", `${said}\nDo not call thread_open again for it.`);
      d.home().closeClassifierCard(r.callId, "answered");
      d.opened(r.workId, said);
      tell(r);
    } catch (e) {
      d.onError(e);
      opening.delete(r.callId);
      r.error = OPEN_FAILED; // shown to the owner as written; the detail went to onError
      save();
      raise(r);
    }
  };

  return {
    ask(workId, title, preview) {
      if (rows.some((r) => r.workId === workId && r.tell === undefined)) return false;
      const text = [
        handoffPointer(workId, preview),
        "",
        "Opens its own thread and worktree.",
        ...handoffFacts(preview).map((f) => `- ${f}`),
        ...(preview.notice ? [`- ${preview.notice}`] : []),
      ].join("\n");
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
      if (opening.has(callId)) throw new HttpError("conflict", `the thread for ${r.workId} is already being opened`);
      if ((answers?.confirm as { value?: unknown } | undefined)?.value === true) {
        opening.add(callId);
        delete r.error;
        save();
        raise(r);
        void open(r).catch(d.onError);
      } else {
        decide(r, "declined", `The owner declined the hand-off of ${r.workId}. Nothing was opened. Do not ask again unless they bring it up.`);
        d.home().closeClassifierCard(callId, answers ? "answered" : "skipped");
        tell(r);
      }
      return { messageId: `card-${callId}`, disposition: "queued" };
    },
    restore() {
      for (const r of [...rows]) {
        if (r.tell === undefined) raise(r);
        else tell(r);
      }
    },
  };
}

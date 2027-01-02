/**
 * The sending side of wolf messages: one owner row on the home thread per message still waiting, kept in `<den>/wolf-message-rows.json`
 * so a restart raises it again. The owner decides on the hub with their sign-in; this side only posts, promotes and hears the decision.
 */
import type { V1Api } from "@wolfpack/client";
import { WOLF_MESSAGE_TEXT_MAX, type Card, type WolfMessageDecision } from "@wolfpack/protocol";
import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import { wolfDeclinedMarker, withWolfDeclinedMarker } from "../threads/thread-message-marker.js";
import { openRowStore } from "../cards/row-store.js";
import type { MessageSender } from "./message-tool.js";

interface Row {
  id: string;
  to: string;
  text: string;
  /** When its row was first raised; a restart raises it with the same time. */
  raisedAt?: string;
  /** Declined, and the home thread has not been told yet. */
  declined?: { reason?: string };
}

/** The home thread as this side uses it. */
interface RowHome {
  raiseClassifierCard(callId: string, card: Card, raisedAt?: string): void;
  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void;
  hasUserMessage(start: string, end: string): boolean;
  submit(text: string, whenBusy: "followUp", refs: [], opts: { origin: "system" }): Promise<unknown>;
}

export interface MessageRows extends MessageSender {
  decided(d: { id: string; decision: WolfMessageDecision; reason?: string }): void;
  /** After the home thread is attached: raise the waiting rows again and deliver notices a restart interrupted. */
  restore(): void;
  /** Stop the pending retries. */
  close(): void;
}

const RETRY_MS = 1_000;
const RETRY_MAX_MS = 60_000;

const callIdOf = (id: string) => `wolf-message-${id}`;

const isRow = (r: unknown): r is Row => {
  const v = r as Partial<Row> | null;
  return (
    typeof v?.id === "string" &&
    typeof v.to === "string" &&
    typeof v.text === "string" &&
    (v.raisedAt === undefined || typeof v.raisedAt === "string") &&
    (v.declined === undefined || (typeof v.declined === "object" && v.declined !== null))
  );
};

export function createMessageRows(d: {
  den: string | undefined;
  wolf: string;
  hub: () => V1Api | undefined;
  home: () => RowHome;
  onError: (e: unknown) => void;
  retryMs?: number;
}): MessageRows {
  const store = openRowStore({ den: d.den, name: "wolf-message-rows.json", label: "wolf message rows", isRow, onError: d.onError });
  let rows = store.rows;
  /** Decided while a post was on its way: the post that returns that id reports it, and no row is raised. */
  const early = new Map<string, { decision: WolfMessageDecision; reason?: string | undefined; told: boolean }>();
  let posting = 0;
  /** Decline notices on their way to the home thread, so a repeated decision does not send a second one. */
  const telling = new Set<string>();
  /** Notice retries, by message id. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  const save = () => store.save(rows);
  /** Also drops a pending retry: a repeated decision may have got the notice through first. */
  const forget = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    rows = rows.filter((r) => r.id !== id);
    save();
  };
  const raise = (r: Row): void => {
    const card = confirmCard({
      tool: "message_wolf",
      title: `${d.wolf} → ${r.to}`,
      question: `Send this message to ${r.to}?`,
      description: r.text,
      confirmLabel: "Send",
      rejectLabel: "✕",
    });
    const meta = { row: "message", messageId: r.id, from: d.wolf, to: r.to, text: r.text };
    d.home().raiseClassifierCard(callIdOf(r.id), { ...card, meta }, r.raisedAt);
  };
  const tellDeclined = (id: string, row: Row | undefined, reason: string | undefined, delay = d.retryMs ?? RETRY_MS): void => {
    // The console knows this notice by "The owner declined your message" and the marker (apps/console/src/systems/thread/model/thread-message.ts): change both sides.
    const said = `The owner declined your message${row ? ` to wolf ${row.to}` : ""} (${id}). It was not delivered.${reason ? ` Reason: ${reason}` : ""}${row ? `\nThe message was:\n${row.text}` : ""}`;
    const text = withWolfDeclinedMarker(said, id);
    if (telling.has(id)) return;
    // A crash after the thread took it and before the row was forgotten: the marker is in its history.
    if (d.home().hasUserMessage("The owner declined your message", wolfDeclinedMarker(id))) return forget(id);
    telling.add(id);
    d.home()
      .submit(text, "followUp", [], { origin: "system" })
      .then(() => forget(id))
      .catch((e) => {
        d.onError(e);
        clearTimeout(timers.get(id));
        if (closed) return;
        const timer = setTimeout(() => tellDeclined(id, row, reason, Math.min(delay * 2, RETRY_MAX_MS)), delay);
        timer.unref();
        timers.set(id, timer);
      })
      .finally(() => telling.delete(id));
  };
  /** No post is on its way any more: a decision none of them claimed is told as its own notice. */
  const posted = (): void => {
    if (--posting > 0) return;
    for (const [id, e] of early) if (e.decision === "declined" && !e.told) tellDeclined(id, undefined, e.reason);
    early.clear();
  };
  const hub = (): V1Api => {
    const api = d.hub();
    if (!api) throw new Error("this wolf has no hub configured");
    return api;
  };
  /** The hub's own refusal as it said it; a request that never got an answer says so. */
  const hubError = (e: unknown, unanswered = ""): Error =>
    e instanceof Error && typeof (e as { status?: unknown }).status === "number"
      ? e
      : new Error(`the hub could not be reached (${e instanceof Error ? e.message : String(e)})${unanswered}`);

  return {
    async send(to, text) {
      if (to === d.wolf) throw new Error("a wolf cannot send a message to itself");
      if (text.length > WOLF_MESSAGE_TEXT_MAX) throw new Error(`the text is ${text.length} characters; at most ${WOLF_MESSAGE_TEXT_MAX}`);
      const api = hub();
      posting++;
      let id: string | undefined;
      let claimed: { decision: WolfMessageDecision; reason?: string | undefined; told: boolean } | undefined;
      try {
        const res = await api.messages.post({ path: { name: d.wolf }, body: { to, text, thread: `${d.wolf}/home` } }).catch((e) => {
          // The hub returns the same undecided message for the same text, so a lost answer can be repeated.
          throw hubError(e, ". The hub may have received it; calling message_wolf again with the same text is safe");
        });
        id = res.message?.id;
        claimed = id ? early.get(id) : undefined;
        if (claimed) claimed.told = true; // this result tells it; the entry stays for another post in flight
      } finally {
        posted();
      }
      if (!id) throw new Error("the hub did not take the message");
      if (claimed) return { id, decided: claimed.decision, ...(claimed.reason ? { reason: claimed.reason } : {}) };
      if (!rows.some((r) => r.id === id)) {
        const row = { id, to, text, raisedAt: new Date().toISOString() };
        rows.push(row);
        save();
        raise(row);
      }
      return { id };
    },
    async promote(id) {
      if (!rows.some((r) => r.id === id && !r.declined)) throw new Error(`no unanswered message ${id}`);
      await hub()
        .messages.promote({ path: { id } })
        .catch((e) => {
          throw hubError(e);
        });
    },
    decided({ id, decision, reason }) {
      const row = rows.find((r) => r.id === id);
      // A post on its way may return this id, also when a row is up (the same text sent again): it must not raise one.
      if (posting > 0) early.set(id, { decision, reason, told: row !== undefined || early.get(id)?.told === true });
      if (!row && posting > 0) return;
      if (row) d.home().closeClassifierCard(callIdOf(id), decision === "sent" ? "answered" : "skipped");
      if (decision === "sent") {
        if (row) forget(id);
        return;
      }
      if (row) {
        row.declined = reason ? { reason } : {};
        save();
      }
      tellDeclined(id, row, reason);
    },
    restore() {
      for (const r of [...rows]) {
        try {
          if (r.declined) tellDeclined(r.id, r, r.declined.reason);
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

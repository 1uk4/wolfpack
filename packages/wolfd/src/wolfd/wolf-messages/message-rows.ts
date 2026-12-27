/**
 * The sending side of wolf messages: one owner row on the home thread per message still waiting, kept in `<den>/wolf-message-rows.json`
 * so a restart raises it again. The owner decides on the hub with their sign-in; this side only posts, promotes and hears the decision.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { V1Api } from "@wolfpack/client";
import { WOLF_MESSAGE_TEXT_MAX, type Card, type WolfMessageDecision } from "@wolfpack/protocol";
import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import { wolfDeclinedMarker, withWolfDeclinedMarker } from "../threads/thread-message-marker.js";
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
}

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

/** The rows on file. A file that does not hold only rows is moved aside (never overwritten) and reported; its good rows are kept. */
function loadRows(file: string | undefined, onError: (e: unknown) => void): Row[] {
  if (!file) return [];
  let rows: Row[] = [];
  let problem: string;
  try {
    const list = (JSON.parse(readFileSync(file, "utf8")) as { rows?: unknown } | null)?.rows;
    if (Array.isArray(list)) rows = list.filter(isRow);
    if (Array.isArray(list) && rows.length === list.length) return rows;
    problem = "it does not hold a list of rows";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    problem = e instanceof Error ? e.message : String(e);
  }
  const aside = `${file}.bad-${Date.now()}`;
  try {
    renameSync(file, aside);
    onError(new Error(`wolf message rows: ${file} was moved to ${aside}: ${problem}`));
  } catch (e) {
    onError(new Error(`wolf message rows: ${file} is unusable (${problem}) and could not be moved aside: ${(e as Error).message}`));
  }
  return rows;
}

export function createMessageRows(d: {
  den: string | undefined;
  wolf: string;
  hub: () => V1Api | undefined;
  home: () => RowHome;
  onError: (e: unknown) => void;
}): MessageRows {
  const file = d.den ? join(d.den, "wolf-message-rows.json") : undefined;
  let rows = loadRows(file, d.onError);
  /** Decided before the post that made them returned: no row is raised for these. */
  const early = new Map<string, WolfMessageDecision>();
  /** Decline notices on their way to the home thread, so a repeated decision does not send a second one. */
  const telling = new Set<string>();
  /** Never throws: the hub already holds what a row stands for, so a full disk must not undo the row or the notice. */
  const save = (): void => {
    if (!file) return;
    try {
      mkdirSync(d.den!, { recursive: true });
      rmSync(`${file}.tmp`, { force: true }); // a leftover would keep its own mode
      writeFileSync(`${file}.tmp`, JSON.stringify({ rows }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      d.onError(e);
    }
  };
  // The file was moved aside: write its good rows back, or the next restart would lose them.
  if (file && rows.length > 0 && !existsSync(file)) save();
  const forget = (id: string): void => {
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
  const tellDeclined = (id: string, to: string | undefined, reason: string | undefined): void => {
    const said = `The owner declined your message${to ? ` to wolf ${to}` : ""} (${id}). It was not delivered.${reason ? ` Reason: ${reason}` : ""}`;
    const text = withWolfDeclinedMarker(said, id);
    if (telling.has(id)) return;
    // A crash after the thread took it and before the row was forgotten: the marker is in its history.
    if (d.home().hasUserMessage("The owner declined your message", wolfDeclinedMarker(id))) return forget(id);
    telling.add(id);
    d.home()
      .submit(text, "followUp", [], { origin: "system" })
      .then(() => forget(id))
      .catch(d.onError)
      .finally(() => telling.delete(id));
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
      const res = await api.messages.post({ path: { name: d.wolf }, body: { to, text, thread: `${d.wolf}/home` } }).catch((e) => {
        // The hub returns the same undecided message for the same text, so a lost answer can be repeated.
        throw hubError(e, ". The hub may have received it; calling message_wolf again with the same text is safe");
      });
      const id = res.message?.id;
      if (!id) throw new Error("the hub did not take the message");
      const decided = early.get(id);
      if (decided) {
        early.delete(id);
        return { id, decided };
      }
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
      if (!row) early.set(id, decision);
      else d.home().closeClassifierCard(callIdOf(id), decision === "sent" ? "answered" : "skipped");
      if (decision === "sent") {
        if (row) forget(id);
        return;
      }
      if (row) {
        row.declined = reason ? { reason } : {};
        save();
      }
      tellDeclined(id, row?.to, reason);
    },
    restore() {
      for (const r of rows) {
        if (r.declined) tellDeclined(r.id, r.to, r.declined.reason);
        else raise(r);
      }
    },
  };
}

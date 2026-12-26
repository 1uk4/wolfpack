/**
 * The sending side of wolf messages: one owner row on the home thread per message still waiting, kept in `<den>/wolf-message-rows.json`
 * so a restart raises it again. The owner decides on the hub with their sign-in; this side only posts, promotes and hears the decision.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isV1Error, type V1Api } from "@wolfpack/client";
import { WOLF_MESSAGE_TEXT_MAX, type Card, type WolfMessageDecision } from "@wolfpack/protocol";
import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import type { MessageSender } from "./message-tool.js";

interface Row {
  id: string;
  to: string;
  text: string;
  /** Declined, and the home thread has not been told yet. */
  declined?: { reason?: string };
}

/** The home thread as this side uses it. */
interface RowHome {
  raiseClassifierCard(callId: string, card: Card): void;
  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void;
  submit(text: string, whenBusy: "followUp", refs: [], opts: { origin: "system" }): Promise<unknown>;
}

export interface MessageRows extends MessageSender {
  decided(d: { id: string; decision: WolfMessageDecision; reason?: string }): void;
  /** After the home thread is attached: raise the waiting rows again and deliver notices a restart interrupted. */
  restore(): void;
}

const callIdOf = (id: string) => `wolf-message-${id}`;

export function createMessageRows(d: {
  den: string | undefined;
  wolf: string;
  hub: () => V1Api | undefined;
  home: () => RowHome;
  onError: (e: unknown) => void;
}): MessageRows {
  const file = d.den ? join(d.den, "wolf-message-rows.json") : undefined;
  let rows: Row[] = [];
  try {
    rows = JSON.parse(readFileSync(file!, "utf8")).rows ?? [];
  } catch {
    /* none, or unreadable */
  }
  /** Decided before the post that made them returned: no row is raised for these. */
  const early = new Set<string>();
  const save = (): void => {
    if (!file) return;
    mkdirSync(d.den!, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ rows }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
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
    d.home().raiseClassifierCard(callIdOf(r.id), { ...card, meta: { row: "message", messageId: r.id, from: d.wolf, to: r.to, text: r.text } });
  };
  const tellDeclined = (id: string, to: string | undefined, reason: string | undefined): void => {
    const text = `The owner declined your message${to ? ` to wolf ${to}` : ""} (${id}). It was not delivered.${reason ? ` Reason: ${reason}` : ""}`;
    d.home()
      .submit(text, "followUp", [], { origin: "system" })
      .then(() => forget(id))
      .catch(d.onError);
  };
  const hub = (): V1Api => {
    const api = d.hub();
    if (!api) throw new Error("this wolf has no hub configured");
    return api;
  };
  /** The hub's own refusal as it said it; a request that never got an answer says so. */
  const hubError = (e: unknown): Error =>
    isV1Error(e) && e.status !== undefined ? e : new Error(`the hub could not be reached (${e instanceof Error ? e.message : String(e)})`);

  return {
    async send(to, text) {
      if (to === d.wolf) throw new Error("a wolf cannot send a message to itself");
      if (text.length > WOLF_MESSAGE_TEXT_MAX) throw new Error(`the text is ${text.length} characters; at most ${WOLF_MESSAGE_TEXT_MAX}`);
      const api = hub();
      const res = await api.messages.post({ path: { name: d.wolf }, body: { to, text, thread: `${d.wolf}/home` } }).catch((e) => {
        throw hubError(e);
      });
      const id = res.message?.id;
      if (!id) throw new Error("the hub did not take the message");
      if (!early.delete(id)) {
        const row = { id, to, text };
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
      if (!row) early.add(id);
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

/**
 * Wolf-to-wolf messages (work-wolfpack-5lTvLWP): the store and the one decision point.
 *
 * PERSISTENCE: one JSON file, `<dataDir>/link/wolf-messages.json`, rewritten atomically (temp + rename). Every mutation runs inside the work
 * write queue (`writeWork`), like the approval requests, so a message and its `message` approval request change together.
 * The two files are not written atomically: the request is written first, is found again by `messageId`, and its decision (the first one)
 * is applied to a message a crash left open (`reconcile` at startup, or the next promote or decide).
 */
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { WOLF_MESSAGE_REASON_MAX, type MessageApprovalRequest, type WolfMessage, type WolfMessageDecision, type WolfMessageStatus } from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { HubError } from "../../server/errors.js";
import type { createApprovalStore, Decider } from "../work/work-approvals.js";

/** What a device that is not the owner's is shown in place of a message's text. */
export const MESSAGE_TEXT_HIDDEN = "Only an owner device can read this message.";
/** Open (pending or promoted) messages one sender may have. */
const OPEN_PER_SENDER = 20;

const wolfMessagesFile = (dataDir: string): string => join(dataDir, "link", "wolf-messages.json");

export interface WolfMessageStoreDeps {
  dataDir: string;
  approvals: ReturnType<typeof createApprovalStore>;
  files?: SyncFilePort;
  now?: () => Date;
  /** A message was posted, or its status or delivery changed (the sender being told changes neither). */
  onChange?: (m: WolfMessage) => void;
}

export function createWolfMessageStore(d: WolfMessageStoreDeps) {
  const files = d.files ?? createSyncFilePort();
  const file = wolfMessagesFile(d.dataDir);
  const now = (): string => (d.now?.() ?? new Date()).toISOString();
  const load = (): WolfMessage[] => {
    const text = files.read(file);
    return text === undefined ? [] : ((JSON.parse(text) as { messages?: WolfMessage[] }).messages ?? []);
  };
  const save = (messages: WolfMessage[]): void => {
    files.ensureDir(dirname(file));
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    files.writeWithMode(tmp, JSON.stringify({ messages }, null, 1), 0o600);
    files.rename(tmp, file);
  };
  const get = (id: string): WolfMessage => {
    const m = load().find((x) => x.id === id);
    if (!m) throw new HubError("not_found", `message not found: ${id}`);
    return m;
  };
  const patch = (id: string, change: Partial<WolfMessage>): WolfMessage => {
    const next = { ...get(id), ...change };
    save(load().map((m) => (m.id === id ? next : m)));
    if (change.status !== undefined || change.deliveredAt !== undefined) d.onChange?.(next);
    return next;
  };

  const isOpen = (m: WolfMessage): boolean => m.status === "pending" || m.status === "promoted";
  const requestOf = (m: WolfMessage, list = d.approvals.list()): MessageApprovalRequest | undefined =>
    list.find((r): r is MessageApprovalRequest => r.kind === "message" && r.messageId === m.id);
  /** Bring an open message in line with its request: adopt its id, and take the owner's decision if it has one. */
  const converge = (m: WolfMessage, found: MessageApprovalRequest | undefined): WolfMessage => {
    if (!found || !isOpen(m)) return m;
    const request = d.approvals.reopenMessage(found);
    if (request.status === "pending") return m.requestId ? m : patch(m.id, { status: "promoted", requestId: request.id });
    const reason = request.reason?.slice(0, WOLF_MESSAGE_REASON_MAX);
    return patch(m.id, {
      status: request.status === "approved" ? "sent" : "declined",
      requestId: request.id,
      decidedAt: request.decidedAt,
      decidedBy: request.decidedBy,
      ...(reason ? { reason } : {}),
    });
  };

  return {
    get,
    /** The sender of a message, undefined for an unknown id. */
    senderOf: (id: string): string | undefined => load().find((m) => m.id === id)?.from,
    decidedIds: (): Set<string> => new Set(load().flatMap((m) => (isOpen(m) ? [] : [m.id]))),
    /** Inside the write queue, or before the hub serves. Closes the gap a crash between the two writes left. */
    reconcile(): void {
      const open = load().filter(isOpen);
      const requests = open.length ? d.approvals.list() : [];
      for (const m of open) converge(m, requestOf(m, requests));
    },
    /** Newest first. */
    list(q: { wolf?: string; status?: WolfMessageStatus; limit?: number } = {}): WolfMessage[] {
      return load()
        .filter((m) => (q.wolf === undefined || m.from === q.wolf || m.to === q.wolf) && (q.status === undefined || m.status === q.status))
        .reverse()
        .slice(0, q.limit ?? 100);
    },
    /** An undecided message with the same sender, recipient and text is returned as it is: a sender repeating a post whose answer it lost. */
    create(body: { from: string; to: string; text: string; fromThread?: string }): WolfMessage {
      const same = load().filter((m) => isOpen(m) && m.from === body.from && m.to === body.to && m.text === body.text);
      const open = same.map((m) => converge(m, requestOf(m))).find(isOpen);
      if (open) return open;
      const all = load();
      if (all.filter((m) => m.from === body.from && (m.status === "pending" || m.status === "promoted")).length >= OPEN_PER_SENDER)
        throw new HubError("conflict", `${body.from} already has ${OPEN_PER_SENDER} messages waiting for the owner; wait for a decision first`);
      const made: WolfMessage = { id: `msg-${randomBytes(6).toString("hex")}`, ...body, createdAt: now(), status: "pending" };
      save([...all, made]);
      d.onChange?.(made);
      return made;
    },
    /** File the approval request of a message. Idempotent: a promoted message keeps its one request. */
    promote(id: string): { message: WolfMessage; request: MessageApprovalRequest; filed: boolean } {
      const before = get(id);
      const existing = requestOf(before);
      const m = converge(before, existing);
      if (existing) return { message: m, request: requestOf(m)!, filed: false };
      if (m.status !== "pending") throw new HubError("conflict", `message ${id} is already ${m.status}`);
      const request = d.approvals.fileMessage({ messageId: m.id, from: m.from, to: m.to, text: m.text }, m.fromThread);
      return { message: patch(id, { status: "promoted", requestId: request.id }), request, filed: true };
    },
    /**
     * The ONE decision point: a direct send or decline, and approve or reject of the request, all end here. The first decision wins; a later
     * call changes nothing and returns the message as it is. Deciding closes the approval request too (`request` is it, when this call closed one).
     */
    decideMessage(
      id: string,
      decision: WolfMessageDecision,
      by: Decider,
      reason?: string,
    ): { message: WolfMessage; changed: boolean; request?: MessageApprovalRequest } {
      const before = get(id);
      if (before.status === "sent" || before.status === "declined") return { message: before, changed: false };
      const existing = requestOf(before);
      const m = converge(before, existing);
      // A crash left the request decided and the message open: that first decision stands.
      if (m.status === "sent" || m.status === "declined") return { message: m, changed: true, request: existing };
      const at = now();
      // Bounded here, so `message.decided` always fits its schema.
      const why = reason?.slice(0, WOLF_MESSAGE_REASON_MAX);
      // The request first: after a crash between the two writes, `converge` applies it to the message.
      const request = existing ? d.approvals.settleMessage(existing.id, decision === "sent" ? "approved" : "rejected", by, at, why) : undefined;
      const message = patch(id, { status: decision, decidedAt: at, decidedBy: { device: by.device, actor: by.actor }, ...(why ? { reason: why } : {}) });
      return { message, changed: true, ...(request ? { request } : {}) };
    },
    /** The recipient's (`deliveredAt`) or the sender's (`notifiedAt`) wolfd took its command. */
    mark(id: string, field: "deliveredAt" | "notifiedAt"): void {
      patch(id, { [field]: now() });
    },
    /** Decided messages that still owe a machine a command. */
    owed(): WolfMessage[] {
      return load().filter((m) => m.decidedAt && (!m.notifiedAt || (m.status === "sent" && !m.deliveredAt)));
    },
  };
}
export type WolfMessageStore = ReturnType<typeof createWolfMessageStore>;

import { TOOL_ASK_EXPIRY_MS, TOOL_ASKS_OPEN_MAX, ToolAskSchema, type Connection, type ServiceBlock, type ToolAskState } from "@wolfpack/protocol";
import { HELPER_ASKS_MAX, type HelperAskBody } from "@wolfpack/protocol/helper-link";
import { HubError } from "../../server/errors.js";
import { blocked, conflict, fileable, invalid, open, waiting, type CurrentTool, type StoredToolAsk } from "./tool-ask-record.js";

const SKEW_MS = 60_000;

export function createHelperAsks(d: {
  now(): number;
  stamp(): string;
  current(wolf: string, connectionId: string, tool: string, helperId?: string): CurrentTool | undefined;
  notReady(s: StoredToolAsk): string | undefined;
  load(): StoredToolAsk[];
  update(edit: (draft: StoredToolAsk[]) => boolean): void;
  find(asks: StoredToolAsk[], id: string): StoredToolAsk;
  finish(s: StoredToolAsk, state: ToolAskState, reason?: string): void;
  settle(blocks: ServiceBlock[] | undefined): void;
}) {
  function readyNow(s: StoredToolAsk): boolean {
    try {
      return !d.notReady(s);
    } catch {
      return false;
    }
  }

  function move(s: StoredToolAsk, body: HelperAskBody): boolean {
    const helper = s.helper!;
    const from = s.ask.state;
    const to = body.state;
    const over = from === "declined" || from === "expired" || from === "void";
    const before = JSON.stringify(s);
    if (to === "declined" || to === "expired" || to === "void") {
      const unsettled = waiting(from) || (s.hubUnknown && !s.claimedAt);
      if (unsettled) {
        delete s.hubUnknown;
        delete s.ask.reason;
        d.finish(s, to === "declined" ? "void" : to, body.reason);
      }
      if (unsettled || over) helper.told = true;
    } else if (to !== "pending" && to !== "approved" && helper.signed && (waiting(from) || over || from === "sending" || s.hubUnknown)) {
      if (to === "sending") {
        if (s.hubUnknown) s.claimedAt ??= d.stamp();
        if (from === "sending" || s.hubUnknown) return JSON.stringify(s) !== before;
        s.ask.state = "sending";
        s.claimedAt = d.stamp();
        delete s.ask.finishedAt;
        delete s.ask.reason;
      } else {
        delete s.hubUnknown;
        delete s.ask.reason;
        d.finish(s, to, body.reason);
        if (body.serviceError !== undefined) s.ask.serviceError = body.serviceError;
        helper.told = true;
      }
    }
    return JSON.stringify(s) !== before;
  }

  function firstReport(
    helperId: string,
    body: HelperAskBody,
    digest: string,
    owner: { wolf: string; service: Connection["service"] } | undefined,
    blocks: ServiceBlock[] | undefined,
  ): void {
    const t = d.now();
    const latest = t + TOOL_ASK_EXPIRY_MS + SKEW_MS;
    if (body.expiresAt <= t || body.expiresAt > latest) throw invalid("the expiry is not believable");
    if (body.filedAt > t + SKEW_MS || body.filedAt < t - TOOL_ASK_EXPIRY_MS - SKEW_MS) throw invalid("the filing time is not believable");
    if (!owner) throw conflict("that is not a service of this helper's user");
    if (!blocks) throw new HubError("machine_offline", "the pack's blocks cannot be read");
    const origin = new URL(body.address).origin;
    const now = fileable(
      d.current(owner.wolf, body.service, body.tool, helperId),
      { service: owner.service, origin, definition: body.definition },
      { mode: "ask", refusal: "that tool is not set to ask first" },
    );
    if (now.keyGeneration !== body.keyGeneration) throw conflict("that request was made with another key");
    const parsed = ToolAskSchema.safeParse({
      id: body.id,
      action: {
        wolf: owner.wolf,
        connectionId: body.service,
        service: owner.service,
        origin,
        tool: body.tool,
        definitionHash: body.definition,
        credentialGeneration: body.keyGeneration,
        argsJson: body.argsJson,
        summary: "",
        emailGuests: false,
      },
      digest,
      state: "pending",
      filedAt: new Date(body.filedAt).toISOString(),
      expiresAt: new Date(body.expiresAt).toISOString(),
    });
    if (!parsed.success) throw invalid("the call is not one the hub can show");
    const ask = parsed.data;
    if (blocked(ask.action, blocks)) throw conflict("the pack blocks that tool");
    const waitingThere = d.load().filter((s) => s.helper?.helperId === helperId && open(s.ask.state));
    if (waitingThere.filter((s) => s.helper!.user === body.user).length >= TOOL_ASKS_OPEN_MAX || waitingThere.length >= HELPER_ASKS_MAX)
      throw conflict("too many calls are already waiting");
    const helper = { helperId, user: body.user, address: body.address, expiresAt: body.expiresAt };
    d.update((draft) => draft.push({ ask, rule: "ask", helper }) > 0);
  }

  return {
    fromHelper(
      helperId: string,
      body: HelperAskBody,
      digest: string,
      owner: { wolf: string; service: Connection["service"] } | undefined,
      blocks: ServiceBlock[] | undefined,
    ): boolean {
      d.settle(blocks);
      const known = d.load().find((s) => s.ask.id === body.id);
      if (!known) {
        if (body.state === "pending") firstReport(helperId, body, digest, owner, blocks);
        return false;
      }
      if (known.helper?.helperId !== helperId) throw conflict("that id is not this helper's");
      if (known.ask.digest !== digest) throw conflict("the content of a request cannot change");
      d.update((draft) => move(d.find(draft, body.id), body));
      return known.helper.signed === true && ["sending", "done", "not_sent", "unknown"].includes(body.state);
    },

    nextApproval(helperId: string): { id: string; user: string; digest: string; expiresAt: number; device: string } | undefined {
      const due = d
        .load()
        .filter((s) => s.helper?.helperId === helperId && !s.helper.signed && s.ask.state === "approved" && readyNow(s))
        .sort((a, b) => Date.parse(a.ask.decidedAt!) - Date.parse(b.ask.decidedAt!))[0];
      if (!due) return undefined;
      const { user, expiresAt } = due.helper!;
      return { id: due.ask.id, user, digest: due.ask.digest, expiresAt, device: due.decidedBy!.device };
    },

    signed(id: string): void {
      d.update((draft) => {
        const { helper } = d.find(draft, id);
        if (helper!.signed) return false;
        helper!.signed = true;
        return true;
      });
    },

    maySend: (id: string): boolean => d.load().some((s) => s.ask.id === id && s.ask.state === "approved" && !s.revoked && !d.notReady(s)),

    approvalRefused(id: string): void {
      d.update((draft) => {
        const s = draft.find((x) => x.ask.id === id);
        if (!s || s.ask.state !== "approved") return false;
        // A repeat can be refused after the first was taken: never "void" here.
        d.finish(s, "unknown", "The computer refused the approval, and the call may or may not have gone out. Check the service before doing anything else.");
        s.hubUnknown = true;
        return true;
      });
    },

    declined(helperId: string): string[] {
      const ended: ToolAskState[] = ["declined", "void", "expired"];
      const dropped = (s: StoredToolAsk) => ended.includes(s.ask.state) || (s.ask.state === "approved" && s.revoked !== undefined);
      const due = d.load().filter((s) => s.helper?.helperId === helperId && !s.helper.told && dropped(s) && d.now() < s.helper.expiresAt);
      const since = (s: StoredToolAsk) => Date.parse(s.ask.finishedAt ?? s.ask.decidedAt!);
      return due
        .sort((a, b) => since(b) - since(a))
        .slice(0, HELPER_ASKS_MAX)
        .map((s) => s.ask.id);
    },
  };
}

/** Keep every read and write here synchronous: that is what serialises them with the connection store's writes. */
import { randomUUID } from "node:crypto";
import { definitionHash } from "@wolfpack/gateway/definition-hash";
import {
  googleBlocks,
  TOOL_ASK_DECLINED_REFUSAL_MS,
  TOOL_ASK_EXPIRY_MS,
  TOOL_ASK_REASON_MAX,
  TOOL_ASK_SENDING_UNKNOWN_MS,
  TOOL_ASKS_FINISHED_KEPT,
  TOOL_ASKS_LISTED_MS,
  TOOL_ASKS_OPEN_MAX,
  ToolAskSchema,
  toolAskDigestInput,
  type ClaimToolAskBody,
  type Connection,
  type FileToolAskBody,
  type ServiceBlock,
  type ToolAsk,
  type ToolAskAction,
  type ToolAskResultBody,
  type ToolAskState,
  type ToolCallApprovalRequest,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";

export type StoredToolAsk = {
  ask: ToolAsk;
  rule: "allow" | "ask";
  decidedBy?: { device: string; actor: string };
  claimedAt?: string;
  /** A claimed call that stopped being acceptable: no claim of it succeeds again. */
  revoked?: string;
  /** `unknown` because no result came in time, so a late result may still replace it. */
  hubUnknown?: true;
  retired?: true;
};

export type CurrentTool = {
  state: Connection["state"];
  hasKey: boolean;
  keyPending: boolean;
  service: Connection["service"];
  origin: string;
  rule?: { mode: "allow" | "ask"; hash: string };
  published?: string;
};

export const isToolAskId = (id: string) => id.startsWith("ask-");

export function parseToolAsks(raw: unknown): StoredToolAsk[] {
  const { asks } = raw as { asks: StoredToolAsk[] };
  for (const s of asks) {
    ToolAskSchema.parse(s.ask);
    if (s.rule !== "allow" && s.rule !== "ask") throw new Error("unexpected shape");
  }
  return asks;
}

const conflict = (m: string) => new HubError("conflict", m);
const blocked = (a: ToolAskAction, blocks: ServiceBlock[] | undefined) =>
  (a.service === "google" ? googleBlocks(blocks ?? []) : (blocks ?? [])).some(
    (b) => (b.service === a.service || b.service === a.origin) && (b.tool === undefined || b.tool === a.tool),
  );
const waiting = (state: ToolAskState) => state === "pending" || state === "approved";
const open = (state: ToolAskState) => waiting(state) || state === "sending";
const of = (s: StoredToolAsk, wolf: string) => s.ask.action.wolf === wolf;
function unready(now: CurrentTool | undefined): string | undefined {
  if (now?.state !== "connected" || !now.hasKey) return "that service is not connected";
  return now.keyPending ? "a new key is waiting for the wolf" : undefined;
}

function statusOf(state: ToolAskState): ToolCallApprovalRequest["status"] {
  if (state === "pending") return "pending";
  return state === "declined" || state === "expired" || state === "void" ? "rejected" : "approved";
}
function requestOf({ ask, decidedBy }: StoredToolAsk, connection: ToolCallApprovalRequest["connection"]): ToolCallApprovalRequest {
  return {
    ...(connection ? { connection } : {}),
    id: ask.id,
    kind: "tool_call",
    requestedBy: { wolf: ask.action.wolf, ...(ask.thread ? { thread: ask.thread } : {}) },
    requestedAt: ask.filedAt,
    preview: null,
    target: null,
    status: statusOf(ask.state),
    ...(ask.decidedAt ? { decidedAt: ask.decidedAt } : {}),
    ...(decidedBy ? { decidedBy } : {}),
    ...(ask.reason ? { reason: ask.reason } : {}),
    ask,
  };
}

export function createToolAsks(d: {
  read(): StoredToolAsk[];
  write(asks: StoredToolAsk[]): void;
  current(wolf: string, connectionId: string, tool: string): CurrentTool | undefined;
  connection(wolf: string, connectionId: string): ToolCallApprovalRequest["connection"];
  now(): number;
  changed(): void;
}) {
  let cache: StoredToolAsk[] | undefined;
  function load(): StoredToolAsk[] {
    if (cache) return cache;
    const stored = d.read();
    const kept = stored.filter((s) => !s.retired);
    if (kept.length < stored.length) {
      try {
        d.write(kept);
      } catch (e) {
        console.error(`hubd: could not delete a retired wolf's tool calls, the next write does: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return (cache = kept);
  }
  const view = (s: StoredToolAsk) => requestOf(s, d.connection(s.ask.action.wolf, s.ask.action.connectionId));
  const stamp = () => new Date(d.now()).toISOString();

  function finish(s: StoredToolAsk, state: ToolAskState, reason?: string): void {
    s.ask.state = state;
    s.ask.finishedAt = stamp();
    if (reason) s.ask.reason = reason.slice(0, TOOL_ASK_REASON_MAX);
  }
  /** A waiting call becomes void; a claimed one may have been sent, so it only loses the right to claim again. */
  function withdraw(s: StoredToolAsk, reason: string): boolean {
    if (waiting(s.ask.state)) finish(s, "void", reason);
    else if (s.ask.state === "sending" && !s.revoked) s.revoked = reason;
    else return false;
    return true;
  }
  function stale(s: StoredToolAsk, blocks: ServiceBlock[] | undefined): string | undefined {
    const a = s.ask.action;
    const now = d.current(a.wolf, a.connectionId, a.tool);
    if (!now || now.state === "disconnecting") return "The service was disconnected.";
    if (!now.rule) return "The tool was turned off.";
    if (now.rule.mode !== s.rule) return "The tool's setting changed.";
    if (now.published !== a.definitionHash || now.rule.hash !== a.definitionHash) return "The tool's definition changed.";
    return blocked(a, blocks) ? "The pack blocks this tool." : undefined;
  }

  const notReady = ({ ask: { action: a } }: StoredToolAsk) => unready(d.current(a.wolf, a.connectionId, a.tool));

  function save(asks: StoredToolAsk[]): void {
    const kept = new Map<string, number>();
    const recent = d.now() - TOOL_ASK_DECLINED_REFUSAL_MS;
    const drop = new Set(
      asks
        .filter((s) => !open(s.ask.state) && !s.hubUnknown)
        .sort((a, b) => Date.parse(b.ask.finishedAt!) - Date.parse(a.ask.finishedAt!))
        .filter((s) => {
          const n = (kept.get(s.ask.action.wolf) ?? 0) + 1;
          kept.set(s.ask.action.wolf, n);
          return n > TOOL_ASKS_FINISHED_KEPT && !(s.ask.state === "declined" && Date.parse(s.ask.finishedAt!) > recent);
        }),
    );
    const next = asks.filter((s) => !drop.has(s));
    try {
      d.write(next);
    } catch (e) {
      cache = undefined;
      throw e;
    }
    cache = next;
  }
  function update(edit: (draft: StoredToolAsk[]) => boolean): void {
    const draft = structuredClone(load());
    if (!edit(draft)) return;
    save(draft);
    d.changed();
  }
  function settle(blocks?: ServiceBlock[], wolf?: string): void {
    update((draft) => {
      let changed = false;
      for (const s of draft) {
        if (!open(s.ask.state) || (wolf !== undefined && s.ask.action.wolf !== wolf)) continue;
        if (waiting(s.ask.state) && d.now() >= Date.parse(s.ask.expiresAt)) {
          finish(s, "expired", "Not decided and run within 24 hours.");
          changed = true;
          continue;
        }
        if (s.ask.state === "sending" && d.now() >= Date.parse(s.claimedAt!) + TOOL_ASK_SENDING_UNKNOWN_MS) {
          finish(s, "unknown", "No result was reported, so the call may or may not have gone out. Check the service before doing anything else.");
          s.hubUnknown = true;
          changed = true;
          continue;
        }
        let why: string | undefined;
        try {
          why = stale(s, blocks);
        } catch {
          continue; // this wolf's records are unreadable: a claim reads them again and fails there
        }
        if (why && withdraw(s, why)) changed = true;
      }
      return changed;
    });
  }
  const find = (asks: StoredToolAsk[], id: string, wolf?: string): StoredToolAsk => {
    const s = asks.find((x) => x.ask.id === id && (wolf === undefined || of(x, wolf)));
    if (!s) throw new HubError("not_found", "no such request");
    return s;
  };
  function change(id: string, wolf: string | undefined, edit: (s: StoredToolAsk) => boolean): StoredToolAsk {
    update((draft) => edit(find(draft, id, wolf)));
    return find(load(), id, wolf);
  }

  return {
    settle,

    wolfOf: (id: string): string | undefined => load().find((s) => s.ask.id === id)?.ask.action.wolf,

    wolves: (): string[] => [...new Set(load().map((s) => s.ask.action.wolf))],

    forget(wolf: string): void {
      update((draft) => {
        const before = draft.length;
        for (let i = before - 1; i >= 0; i--) if (of(draft[i]!, wolf)) draft.splice(i, 1);
        return draft.length < before;
      });
    },

    /** Withdraws the open calls of a wolf, or of one of its connections. A corrupt file is left alone: nothing in it can be claimed. */
    revoke(wolf: string, connectionId: string | undefined, reason: string): void {
      try {
        load();
      } catch {
        return;
      }
      update((draft) => {
        let changed = false;
        for (const s of draft) {
          const a = s.ask.action;
          if (!of(s, wolf) || (connectionId !== undefined && a.connectionId !== connectionId)) continue;
          if (withdraw(s, reason)) changed = true;
        }
        return changed;
      });
    },

    file(wolf: string, body: FileToolAskBody, blocks: ServiceBlock[]): ToolAsk {
      const { action, digest, thread } = body;
      if (action.wolf !== wolf) throw new HubError("invalid_request", "the action names another wolf");
      if (definitionHash(toolAskDigestInput(action)) !== digest) throw new HubError("invalid_request", "the digest is not the action's");
      settle(blocks, wolf);
      const now = d.current(wolf, action.connectionId, action.tool);
      const why = unready(now);
      if (!now || why) throw conflict(why ?? "that service is not connected");
      if (now.service !== action.service || now.origin !== action.origin) throw conflict("the action does not name that connection's service");
      if (!now.rule) throw conflict("that tool is off");
      if (now.published !== action.definitionHash || now.rule.hash !== action.definitionHash) throw conflict("that tool's definition has changed");
      if (blocked(action, blocks)) throw conflict("the pack blocks that tool");
      const mine = load().filter((s) => of(s, wolf));
      const same = mine.find((s) => s.ask.digest === digest && open(s.ask.state));
      if (same) return same.ask;
      const since = d.now() - TOOL_ASK_DECLINED_REFUSAL_MS;
      if (mine.some((s) => s.ask.digest === digest && s.ask.state === "declined" && Date.parse(s.ask.decidedAt!) > since))
        throw conflict("the owner declined this same call less than an hour ago");
      if (mine.filter((s) => open(s.ask.state)).length >= TOOL_ASKS_OPEN_MAX) throw conflict(`${TOOL_ASKS_OPEN_MAX} calls are already waiting`);
      const ask: ToolAsk = {
        id: `ask-${randomUUID()}`,
        action,
        digest,
        ...(thread ? { thread } : {}),
        state: "pending",
        filedAt: stamp(),
        expiresAt: new Date(d.now() + TOOL_ASK_EXPIRY_MS).toISOString(),
      };
      const rule = now.rule.mode;
      update((draft) => draft.push({ ask, rule }) > 0);
      return ask;
    },

    list(wolf: string, blocks: ServiceBlock[]): ToolAsk[] {
      settle(blocks, wolf);
      const since = d.now() - TOOL_ASKS_LISTED_MS;
      const due = (s: StoredToolAsk) => open(s.ask.state) || s.hubUnknown || Date.parse(s.ask.finishedAt!) >= since;
      return load().flatMap((s) => (of(s, wolf) && due(s) ? [s.ask] : []));
    },

    get(id: string, blocks?: ServiceBlock[]): ToolCallApprovalRequest {
      settle(blocks);
      return view(find(load(), id));
    },

    requests(status: string, blocks?: ServiceBlock[]): ToolCallApprovalRequest[] {
      settle(blocks);
      return load()
        .map(view)
        .filter((r) => r.status === status);
    },

    cardKeys: (): Set<string> => new Set(load().map((s) => `${s.ask.action.wolf}:${s.ask.id}`)),

    decide(id: string, approve: boolean, by: { actor: string; device: string }, reason: string | undefined, blocks?: ServiceBlock[]) {
      settle(blocks);
      let refused: string | undefined;
      const done = change(id, undefined, (s) => {
        const already = approve ? statusOf(s.ask.state) === "approved" : s.ask.state === "declined";
        if (already) return false;
        if (s.ask.state !== "pending") {
          refused = `this request is already ${s.ask.state}`;
          return false;
        }
        const why = approve ? stale(s, blocks) : undefined;
        if (why) {
          refused = why;
          return withdraw(s, why);
        }
        refused = approve ? notReady(s) : undefined;
        if (refused) return false;
        s.ask.decidedAt = stamp();
        s.decidedBy = by;
        if (approve) s.ask.state = "approved";
        else finish(s, "declined", reason);
        return true;
      });
      if (refused) throw conflict(refused);
      return view(done);
    },

    claim(wolf: string, id: string, body: ClaimToolAskBody, blocks: ServiceBlock[]): ToolAsk {
      settle(blocks, wolf);
      let refused: string | undefined;
      const done = change(id, wolf, (s) => {
        if (s.ask.digest !== body.digest) refused = "the digest is not the approved one";
        else if (s.ask.state === "sending") {
          // A repeat is answered only while the call could still be claimed for the first time.
          if (s.ask.attempt !== body.attempt) refused = "another attempt has this call";
          else refused = s.revoked ?? (d.now() >= Date.parse(s.ask.expiresAt) ? "the approval has expired" : (stale(s, blocks) ?? notReady(s)));
        } else if (s.ask.state !== "approved") refused = `this request is ${s.ask.state}`;
        else {
          const why = stale(s, blocks);
          if (why) {
            refused = why;
            return withdraw(s, why);
          }
          refused = notReady(s);
          if (refused) return false;
          s.ask.state = "sending";
          s.ask.attempt = body.attempt;
          s.claimedAt = stamp();
          return true;
        }
        return false;
      });
      if (refused) throw conflict(refused);
      return done.ask;
    },

    result(wolf: string, id: string, body: ToolAskResultBody): ToolAsk {
      settle(undefined, wolf);
      return change(id, wolf, (s) => {
        if (s.ask.attempt !== body.attempt) throw conflict("that attempt did not claim this call");
        const serviceError = body.state === "done" ? body.serviceError : undefined;
        if (s.ask.state !== "sending" && !s.hubUnknown) {
          if (s.ask.state === body.state && s.ask.serviceError === serviceError) return false;
          throw conflict(`a result is already recorded: ${s.ask.state}`);
        }
        delete s.hubUnknown;
        delete s.ask.reason;
        finish(s, body.state, body.state === "done" ? undefined : body.reason);
        if (serviceError !== undefined) s.ask.serviceError = serviceError;
        return true;
      }).ask;
    },
  };
}

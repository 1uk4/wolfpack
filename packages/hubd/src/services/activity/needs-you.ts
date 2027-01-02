/**
 * GET /v1/needs-you (decision 0072): what waits for the owner, built on read.
 * Cards come from the wolves (fan-out over the relay's bounded collector, supplied as `readWolves`), approvals and conflict cards from the
 * approvals store. The state is each wolf's last answer (kept on disk by the store), so a wolf that stops answering is "down" (named in `stale`), not "empty".
 * Everything here is async or plain array work over a handful of rows: hubd runs on one CPU under a watchdog.
 */
import type { ApprovalRequest, NeedsYou, NeedsYouItem } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { MESSAGE_TEXT_HIDDEN } from "../messages/wolf-messages.js";
import type { NeedsYouStore } from "./needs-you-store.js";

/** One wolf's raw answers: its pending cards and its thread list. Parsed loosely: a bad row is skipped, never thrown. */
export interface WolfAnswer {
  cards: unknown[];
  threads: unknown[];
}
export interface WolfRead {
  answers: Map<string, WolfAnswer>;
  /** Wolves that did not (offline, asleep, timed out, bad answer). */
  unavailable: string[];
  /** Every wolf the registry lists, answered or not: a cache entry of a wolf that is not here is dropped. */
  wolves: string[];
}

export interface NeedsYouCaller {
  /** A device that is not the owner's: message cards are listed without their text. */
  hideMessageText?: boolean;
  /** The owner: sees everything. */
  all: boolean;
  /** Non-owner: which wolves' cards it may see. */
  wolf?: (name: string) => boolean;
  /** Non-owner: which workspaces' approvals and conflicts it may see. */
  domain?: (domain: string) => boolean;
}

const NEEDS_YOU_CACHE_MS = 60_000;
/** One fan-out answers every read inside this window (and every read that arrives while it runs). */
const NEEDS_YOU_SHARE_MS = 1_500;
const DEFAULT_LIMIT = 50;
const CLOCK_SKEW_MS = 5_000;
const MAX_PARENT_HOPS = 64;

interface Cached {
  at: number;
  answer: WolfAnswer;
  kept?: string;
}
type Row = Record<string, unknown>;
const asRow = (v: unknown): Row | undefined => (typeof v === "object" && v !== null ? (v as Row) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const ms = (iso: string): number => {
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
};

/** The card title, else the first field label, else "Question". */
function cardHeadline(card: Row | undefined): string {
  const title = str(card?.title);
  if (title) return title;
  const fields = Array.isArray(card?.fields) ? (card!.fields as unknown[]) : [];
  return str(asRow(fields[0])?.label) ?? "Question";
}

/** `work-<domain>-<id>`: the domain is the second segment. */
const domainOf = (workId: string): string => workId.split("-")[1] ?? "";

export function createNeedsYou(deps: {
  readWolves: () => Promise<WolfRead>;
  pendingRequests: () => ApprovalRequest[];
  decidedMessages?: () => Set<string>;
  toolAskIds?: () => Set<string>;
  /** Titles of work items by full id (ids it does not know are left out). Called once per read, sync and cheap. */ titleOf?: (
    ids: string[],
  ) => Map<string, string>;
  /** Which of these work item ids exist. A request whose item is gone is left out. Absent: all exist. */ existing?: (ids: string[]) => Set<string>;
  /** Loop runs that ask for the owner (work-wolfpack-kb6NIjj). */
  loopAttention?: () => { workId: string; runId: string; raisedAt: string; text: string }[];
  /** The wolf and thread of a loop run, when the run store still has it (so a loop entry can open its thread). `wolf` is attached to the item only when there is a thread. */
  loopRun?: (workId: string, runId: string) => { wolf: string; threadId?: string } | undefined;
  now?: () => number;
  store?: NeedsYouStore;
}) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, Cached>();
  const restored = deps.store?.loaded.then((wolves) => {
    for (const [name, answer] of wolves) cache.set(name, { at: -Infinity, answer, kept: JSON.stringify(answer) });
  });

  /** The host thread of `id`: follow parent links to the root, stopping at a missing parent or a thread already seen (a cycle). */
  function host(id: string, threads: Map<string, Row>): { id: string; title?: string } {
    const seen = new Set<string>([id]);
    let cur = id;
    for (let hop = 0; hop < MAX_PARENT_HOPS; hop++) {
      const parent = str(threads.get(cur)?.parentThreadId);
      if (!parent || seen.has(parent) || !threads.has(parent)) break;
      seen.add(parent);
      cur = parent;
    }
    return { id: cur, title: str(threads.get(cur)?.title) };
  }

  function threadsById(a: WolfAnswer): Map<string, Row> {
    const threads = new Map<string, Row>();
    for (const t of a.threads) {
      const r = asRow(t);
      const id = str(r?.id);
      if (r && id) threads.set(id, r);
    }
    return threads;
  }

  function threadFields(threadId: string, threads: Map<string, Row>) {
    const title = str(threads.get(threadId)?.title);
    const h = host(threadId, threads);
    return {
      threadId,
      ...(title ? { threadTitle: title } : {}),
      ...(h.id !== threadId ? { hostThreadId: h.id, ...(h.title ? { hostTitle: h.title } : {}) } : {}),
    };
  }

  function offeredBy(row: Row, card: Row | undefined): string[] {
    if (card?.tool !== "task_graduate" || row.heldSkip || row.heldAnswer || !Array.isArray(card.fields)) return [];
    const picked = (card.fields as unknown[]).map(asRow).find((f) => f?.id === "picked");
    const options = Array.isArray(picked?.options) ? (picked.options as unknown[]) : [];
    return options.flatMap((o) => str(asRow(o)?.value) ?? []);
  }

  function listedCards(a: WolfAnswer, threads: Map<string, Row>) {
    return a.cards.flatMap((c) => {
      const row = asRow(c);
      const threadId = str(row?.threadId);
      const callId = str(row?.callId);
      const raisedAt = str(row?.raisedAt);
      if (!row || !threadId || !callId || !raisedAt) return [];
      const thread = threads.get(threadId);
      return thread?.closed === true && thread.kind !== "loop" ? [] : [{ row, threadId, callId, raisedAt }];
    });
  }

  function keptOf(a: WolfAnswer): string | undefined {
    const threads = threadsById(a);
    const wanted = new Map<string, Row>();
    const cards = listedCards(a, threads).map(({ row, threadId, callId, raisedAt }) => {
      for (let id: string | undefined = threadId; id && !wanted.has(id); id = str(threads.get(id)?.parentThreadId)) {
        const t = threads.get(id);
        if (!t) break;
        wanted.set(id, { id, title: t.title, parentThreadId: t.parentThreadId, closed: t.closed, kind: t.kind });
      }
      return { threadId, callId, raisedAt, card: row.card, heldAnswer: row.heldAnswer, heldSkip: row.heldSkip };
    });
    return cards.length ? JSON.stringify({ cards, threads: [...wanted.values()] }) : undefined;
  }

  /** `requested` (an offline wolf only): a graduation card offering one of these is left out, so its requests are listed and can be decided. */
  function cardItems(wolf: string, a: WolfAnswer, offered: Map<string, number>, requested?: Set<string>): NeedsYouItem[] {
    const threads = threadsById(a);
    const out: NeedsYouItem[] = [];
    for (const { row: r, threadId, callId, raisedAt } of listedCards(a, threads)) {
      const card = asRow(r.card);
      const offers = offeredBy(r, card);
      if (offers.some((id) => requested?.has(id))) continue;
      for (const id of offers) offered.set(id, Math.max(ms(raisedAt), offered.get(id) ?? 0));
      out.push({
        key: `card:${wolf}:${threadId}:${callId}`,
        kind: "card",
        raisedAt,
        headline: cardHeadline(card),
        wolf,
        ...threadFields(threadId, threads),
        callId,
        ...(card ? { card: card as NeedsYouItem["card"] } : {}),
        ...(r.heldAnswer ? { heldAnswer: r.heldAnswer as NeedsYouItem["heldAnswer"] } : {}),
      });
    }
    return out;
  }

  /** A wolf message row carries the text in its meta and as a field's description. */
  function withoutMessageText(i: NeedsYouItem): NeedsYouItem {
    const card = i.card;
    if (card?.meta?.["row"] !== "message") return i;
    const fields = card.fields.map((f) => (f.description === undefined ? f : { ...f, description: MESSAGE_TEXT_HIDDEN }));
    return { ...i, card: { ...card, fields, meta: { ...card.meta, text: MESSAGE_TEXT_HIDDEN } } };
  }

  function requestItem(r: ApprovalRequest, title?: string): NeedsYouItem {
    if (r.kind === "tool_call") {
      const { wolf, service, origin, tool } = r.ask.action;
      return {
        key: `approval:${r.id}`,
        kind: "approval",
        raisedAt: r.requestedAt,
        headline: `Allow ${tool} on ${service === "posthog" ? "PostHog" : new URL(origin).host}?`,
        wolf,
        requestId: r.id,
        approvalKind: r.kind,
      };
    }
    if (r.kind === "message")
      return {
        key: `approval:${r.id}`,
        kind: "approval",
        raisedAt: r.requestedAt,
        headline: `Message from ${r.from} to ${r.to}`,
        requestId: r.id,
        approvalKind: r.kind,
      };
    if (r.kind === "conflict") {
      const c = r.conflict?.card;
      return {
        key: `conflict:${r.id}`,
        kind: "conflict",
        raisedAt: r.requestedAt,
        headline: `Conflict: ${title ?? r.workId}`,
        ...(title ? { title } : {}),
        requestId: r.id,
        workId: r.workId,
        approvalKind: r.kind,
        ...(c ? { outboxId: c.outboxId, resolutions: [...c.resolutions] } : {}),
      };
    }
    return {
      key: `approval:${r.id}`,
      kind: "approval",
      raisedAt: r.requestedAt,
      headline: `${r.kind} approval: ${title ?? r.workId}`,
      requestId: r.id,
      workId: r.workId,
      approvalKind: r.kind,
      ...(title ? { title } : {}),
    };
  }

  function originOf(r: ApprovalRequest, served: Map<string, WolfAnswer>) {
    const { wolf, thread } = r.requestedBy ?? {};
    if (r.kind === "conflict" || r.kind === "reassign" || !wolf || !thread) return {};
    const a = served.get(wolf);
    if (!a) return {};
    const threads = threadsById(a);
    const row = threads.get(thread);
    return row && row.closed !== true ? { wolf, ...threadFields(thread, threads) } : {};
  }

  const order = (a: NeedsYouItem, b: NeedsYouItem): number => ms(a.raisedAt) - ms(b.raisedAt) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const cursorOf = (i: NeedsYouItem): string => Buffer.from(`${ms(i.raisedAt)}\n${i.key}`).toString("base64url");
  function afterCursor(cursor: string): ((i: NeedsYouItem) => boolean) | undefined {
    const [t, ...k] = Buffer.from(cursor, "base64url").toString("utf8").split("\n");
    const at = Number(t);
    const key = k.join("\n");
    if (!Number.isFinite(at) || !key) return undefined;
    return (i) => ms(i.raisedAt) > at || (ms(i.raisedAt) === at && i.key > key);
  }

  /** One in-flight fan-out for everyone, and its answer for NEEDS_YOU_SHARE_MS. Callers are told apart only after it, by filtering. Neither serves a fan-out begun at or before `since`. */
  let inflight: { began: number; got: Promise<WolfRead> } | undefined;
  let shared: { began: number; at: number; got: WolfRead } | undefined;
  function sharedRead(since: number): Promise<WolfRead> {
    if (shared && shared.began > since && now() - shared.at < NEEDS_YOU_SHARE_MS) return Promise.resolve(shared.got);
    if (inflight) {
      if (inflight.began > since) return inflight.got;
      const again = () => sharedRead(since);
      return inflight.got.then(again, again);
    }
    const began = now();
    const got = deps
      .readWolves()
      .then((got) => {
        const t = now();
        const known = new Set(got.wolves);
        for (const name of [...cache.keys()]) if (!known.has(name)) cache.delete(name);
        for (const [name, answer] of got.answers) cache.set(name, { at: t, answer, kept: deps.store && keptOf(answer) });
        deps.store?.save([...cache].flatMap(([name, c]): [string, string][] => (c.kept ? [[name, c.kept]] : [])));
        shared = { began, at: t, got };
        return got;
      })
      .finally(() => {
        inflight = undefined;
      });
    inflight = { began, got };
    return got;
  }

  return {
    async read(
      caller: NeedsYouCaller,
      q: { limit?: number; cursor?: string; include?: "message" | "tool_call"; held?: "1" },
      since = -Infinity,
    ): Promise<NeedsYou> {
      const after = q.cursor ? afterCursor(q.cursor) : undefined;
      if (q.cursor && !after) throw new HubError("invalid_request", "cursor is not one this hub issued");
      if (restored) await restored;
      const got = await sharedRead(since);
      const t = now();
      const stale = [...new Set(got.unavailable)].sort();
      let items: NeedsYouItem[] = [];
      const visibleWolf = (n: string): boolean => caller.all || caller.wolf?.(n) === true;
      const served = new Map<string, WolfAnswer>();
      const offered = new Map<string, number>();
      // A message request has no work item, so no domain: only a caller who reads everything sees it.
      const pendingAll = deps
        .pendingRequests()
        .filter(
          (r) =>
            r.status === "pending" &&
            (r.kind !== "tool_call" || q.include === "tool_call") &&
            (r.kind !== "message" || q.include !== undefined) &&
            (caller.all || (r.workId !== undefined && caller.domain?.(domainOf(r.workId)) === true)),
        );
      const alive = pendingAll.length ? deps.existing?.([...new Set(pendingAll.flatMap((r) => r.workId ?? []))]) : undefined;
      const visible = alive ? pendingAll.filter((r) => r.workId === undefined || alive.has(r.workId)) : pendingAll;
      const titles = visible.length ? deps.titleOf?.([...new Set(visible.flatMap((r) => r.workId ?? []))]) : undefined;
      const requested = new Set(visible.flatMap((r) => (r.kind === "graduate" ? [r.workId] : [])));
      for (const [name, c] of cache) {
        if (!visibleWolf(name)) continue;
        const fresh = got.answers.has(name);
        const recent = fresh || t - c.at <= NEEDS_YOU_CACHE_MS;
        if (!recent && !q.held) continue; // older than this is sent only to a client that can show it as offline
        if (recent) served.set(name, c.answer);
        items.push(...cardItems(name, c.answer, offered, recent ? undefined : requested));
      }
      // A promoted message is both a card on the sender's thread and a request: keep the request, and only one this caller sees.
      const hidden = new Set<unknown>(visible.flatMap((r) => (r.kind === "message" ? [r.messageId] : [])));
      if (items.some((i) => i.card?.meta?.["row"] === "message")) for (const id of deps.decidedMessages?.() ?? []) hidden.add(id);
      items = items.filter((i) => !(i.card?.meta?.["row"] === "message" && hidden.has(i.card.meta["messageId"])));
      if (q.include === "tool_call" && caller.all && items.some((i) => i.card?.meta?.["row"] === "tool-ask")) {
        const asked = deps.toolAskIds?.();
        items = items.filter((i) => !(i.card?.meta?.["row"] === "tool-ask" && asked?.has(`${i.wolf}:${String(i.card.meta["askId"])}`)));
      }
      for (const r of visible) {
        const card = r.kind === "graduate" ? offered.get(r.workId) : undefined;
        if (card !== undefined && ms(r.requestedAt) >= card + CLOCK_SKEW_MS) continue;
        items.push({ ...requestItem(r, r.workId ? titles?.get(r.workId) : undefined), ...originOf(r, served) });
      }
      const loopRows = (deps.loopAttention?.() ?? []).filter((a) => caller.all || caller.domain?.(domainOf(a.workId)) === true);
      const loopIds = [...new Set(loopRows.map((a) => a.workId))];
      const loopAlive = loopIds.length ? deps.existing?.(loopIds) : undefined;
      const loopTitles = loopIds.length ? deps.titleOf?.(loopIds) : undefined;
      for (const a of loopRows) {
        if (loopAlive && !loopAlive.has(a.workId)) continue;
        const title = loopTitles?.get(a.workId) ?? a.workId;
        const run = deps.loopRun?.(a.workId, a.runId);
        items.push({
          key: `loop:${a.workId}`,
          kind: "loop",
          raisedAt: a.raisedAt,
          headline: `${title}: ${a.text}`,
          workId: a.workId,
          title,
          ...(run?.threadId ? { wolf: run.wolf, threadId: run.threadId } : {}),
        });
      }
      items.sort(order);
      const counts = {
        total: items.length,
        card: items.filter((i) => i.kind === "card").length,
        approval: items.filter((i) => i.kind === "approval").length,
        conflict: items.filter((i) => i.kind === "conflict").length,
        loop: items.filter((i) => i.kind === "loop").length,
      };
      const rest = after ? items.filter(after) : items;
      const limit = q.limit ?? DEFAULT_LIMIT;
      const page = caller.hideMessageText ? rest.slice(0, limit).map(withoutMessageText) : rest.slice(0, limit);
      return {
        items: page,
        counts,
        stale: stale.filter((n) => caller.all || caller.wolf?.(n) === true),
        next: rest.length > limit ? cursorOf(page[page.length - 1]!) : null,
      };
    },
  };
}

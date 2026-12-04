/**
 * GET /v1/needs-you (decision 0072): what waits for the owner, built on read.
 *
 * Cards come from the wolves (fan-out over the relay's bounded collector, supplied as `readWolves`), approvals and conflict cards from the
 * approvals store. The only state is a 60 s last-good answer per wolf, so a wolf that stops answering is "down" (named in `stale`), not "empty".
 * Everything here is async or plain array work over a handful of rows: hubd runs on one CPU under a watchdog.
 */
import type { ApprovalRequest, NeedsYou, NeedsYouItem } from "@wolfpack/protocol";

/** One wolf's raw answers: its pending cards and its thread list. Parsed loosely: a bad row is skipped, never thrown. */
export interface WolfAnswer { cards: unknown[]; threads: unknown[] }
export interface WolfRead {
  /** Wolves that answered. */
  answers: Map<string, WolfAnswer>;
  /** Wolves that did not (offline, asleep, timed out, bad answer). */
  unavailable: string[];
  /** Every wolf the registry lists, answered or not: a cache entry of a wolf that is not here is dropped. */
  wolves: string[];
}

export interface NeedsYouCaller {
  /** The owner: sees everything. */
  all: boolean;
  /** Non-owner: which wolves' cards it may see. */
  wolf?: (name: string) => boolean;
  /** Non-owner: which workspaces' approvals and conflicts it may see. */
  domain?: (domain: string) => boolean;
}

export const NEEDS_YOU_CACHE_MS = 60_000;
const DEFAULT_LIMIT = 50;
const MAX_PARENT_HOPS = 64;

interface Cached { at: number; answer: WolfAnswer }
type Row = Record<string, unknown>;
const asRow = (v: unknown): Row | undefined => (typeof v === "object" && v !== null ? (v as Row) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const ms = (iso: string): number => { const n = Date.parse(iso); return Number.isNaN(n) ? 0 : n; };

/** The card title, else the first field label, else "Question". */
function cardHeadline(card: Row | undefined): string {
  const title = str(card?.title);
  if (title) return title;
  const fields = Array.isArray(card?.fields) ? (card!.fields as unknown[]) : [];
  return str(asRow(fields[0])?.label) ?? "Question";
}

/** `work-<domain>-<id>`: the domain is the second segment. */
const domainOf = (workId: string): string => workId.split("-")[1] ?? "";

export function createNeedsYou(deps: { readWolves: () => Promise<WolfRead>; pendingRequests: () => ApprovalRequest[]; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, Cached>();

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

  function cardItems(wolf: string, a: WolfAnswer): NeedsYouItem[] {
    const threads = new Map<string, Row>();
    for (const t of a.threads) { const r = asRow(t); const id = str(r?.id); if (r && id) threads.set(id, r); }
    const out: NeedsYouItem[] = [];
    for (const c of a.cards) {
      const r = asRow(c);
      const threadId = str(r?.threadId);
      const callId = str(r?.callId);
      const raisedAt = str(r?.raisedAt);
      if (!r || !threadId || !callId || !raisedAt) continue;
      const card = asRow(r.card);
      const h = host(threadId, threads);
      out.push({
        key: `card:${wolf}:${threadId}:${callId}`,
        kind: "card",
        raisedAt,
        headline: cardHeadline(card),
        wolf,
        threadId,
        ...(str(threads.get(threadId)?.title) ? { threadTitle: str(threads.get(threadId)?.title) } : {}),
        ...(h.id !== threadId ? { hostThreadId: h.id, ...(h.title ? { hostTitle: h.title } : {}) } : {}),
        callId,
        ...(card ? { card: card as NeedsYouItem["card"] } : {}),
        ...(r.heldAnswer ? { heldAnswer: r.heldAnswer as NeedsYouItem["heldAnswer"] } : {}),
      });
    }
    return out;
  }

  function requestItem(r: ApprovalRequest): NeedsYouItem {
    if (r.kind === "conflict") {
      const c = r.conflict?.card;
      return { key: `conflict:${r.id}`, kind: "conflict", raisedAt: r.requestedAt, headline: `Conflict: ${r.workId}`, requestId: r.id, workId: r.workId, approvalKind: r.kind, ...(c ? { outboxId: c.outboxId, resolutions: [...c.resolutions] } : {}) };
    }
    return { key: `approval:${r.id}`, kind: "approval", raisedAt: r.requestedAt, headline: `${r.kind} approval: ${r.workId}`, requestId: r.id, workId: r.workId, approvalKind: r.kind, title: r.workId };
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

  return {
    async read(caller: NeedsYouCaller, q: { limit?: number; cursor?: string }): Promise<NeedsYou> {
      const got = await deps.readWolves();
      const t = now();
      const known = new Set(got.wolves);
      for (const name of [...cache.keys()]) if (!known.has(name)) cache.delete(name);
      for (const [name, answer] of got.answers) cache.set(name, { at: t, answer });
      const stale = [...new Set(got.unavailable)].sort();
      const items: NeedsYouItem[] = [];
      const visibleWolf = (n: string): boolean => caller.all || caller.wolf?.(n) === true;
      for (const [name, c] of cache) {
        if (!visibleWolf(name)) continue;
        if (!got.answers.has(name) && t - c.at > NEEDS_YOU_CACHE_MS) continue; // a stale answer older than the limit is not served
        items.push(...cardItems(name, c.answer));
      }
      for (const r of deps.pendingRequests()) {
        if (r.status !== "pending") continue;
        if (!caller.all && caller.domain?.(domainOf(r.workId)) !== true) continue;
        items.push(requestItem(r));
      }
      items.sort(order);
      const counts = { total: items.length, card: items.filter((i) => i.kind === "card").length, approval: items.filter((i) => i.kind === "approval").length, conflict: items.filter((i) => i.kind === "conflict").length };
      const after = q.cursor ? afterCursor(q.cursor) : undefined;
      const rest = after ? items.filter(after) : items;
      const limit = q.limit ?? DEFAULT_LIMIT;
      const page = rest.slice(0, limit);
      return { items: page, counts, stale: stale.filter((n) => caller.all || caller.wolf?.(n) === true), ...(rest.length > limit ? { nextCursor: cursorOf(page[page.length - 1]!) } : {}) };
    },
  };
}

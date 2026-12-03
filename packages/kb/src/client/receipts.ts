/**
 * Read a wolf's contribution receipts (F9b-4; decision 0082): the hub's `GET /v1/contributions/receipts` when a hub is the target,
 * else the local lane's receipt files. Both answer the same typed, paged shape (`ContributionReceiptPage`).
 *
 * `null` = unknown: a hub is the target but did not answer usefully (unreachable, any non-2xx including a 403, a malformed answer). It is never "no
 * receipts". An older hub answers only `curated`; the page then has no receipts and `curated` carries the old list.
 */
import { CONTRIBUTION_RECEIPTS_DEFAULT_LIMIT, ContributionReceiptsResponseSchema, type ContributionReceiptPage } from "@wolfpack/protocol";
import { inboxDir, readReceiptPage, receiptsDir, type KbRoots } from "../shared/index.js";
import type { KbHubTarget } from "./search.js";

export interface ReceiptsQuery {
  /** The wolf whose receipts to read. Always sent: a host with several wolves answers 400 without it. */
  wolf: string;
  limit?: number;
  /** The `next` of the previous page. */
  cursor?: string;
}

export interface ReceiptsResult extends ContributionReceiptPage {
  source: "hub" | "local";
  /** Only from an older hub that answers the old list alone: every den topic id the curator handled. */
  curated?: string[];
}

const ReadShape = ContributionReceiptsResponseSchema.partial({ receipts: true });

export async function readReceipts(roots: KbRoots | undefined, hub: KbHubTarget | undefined, q: ReceiptsQuery): Promise<ReceiptsResult | null> {
  if (!hub) {
    if (!roots) return null;
    const page = await readReceiptPage(receiptsDir(roots, q.wolf), { limit: q.limit ?? CONTRIBUTION_RECEIPTS_DEFAULT_LIMIT, ...(q.cursor ? { cursor: q.cursor } : {}), handledDir: `${inboxDir(roots, q.wolf)}/_processed` });
    return { ...page, source: "local" };
  }
  try {
    const qs = new URLSearchParams({ wolf: q.wolf, ...(q.limit ? { limit: String(q.limit) } : {}), ...(q.cursor ? { cursor: q.cursor } : {}) });
    const res = await (hub.fetch ?? fetch)(`${hub.baseUrl.replace(/\/+$/, "")}/v1/contributions/receipts?${qs}`, {
      headers: hub.token ? { Authorization: `Bearer ${hub.token}` } : {},
      signal: AbortSignal.timeout(hub.timeoutMs ?? 5000),
    });
    if (!res.ok) return null;
    const parsed = ReadShape.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) return null;
    const { receipts, next, curated } = parsed.data;
    return receipts ? { receipts, ...(next ? { next } : {}), source: "hub" } : { receipts: [], source: "hub", curated };
  } catch {
    return null;
  }
}

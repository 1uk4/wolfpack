// boundary-allow: paths: reads the curator's receipt files (<opsRoot>/receipts/<wolf>/) and, for old receipts, the handled contribution's domain.
/**
 * Read the curator's receipts as typed, paged records (F9b-4; decision 0082). The receipt file format is the writer's
 * (`librarian/commit.ts` `writeReceipt`); this is its one reader for the hub route and the local lane.
 *
 * One receipt file per contribution: `<denTopicId>-<10 hex>.md`. Paging lists the directory names (cheap, no file reads), takes
 * the names after the cursor and reads only that page's files, so a request costs `limit` reads however many receipts exist.
 *
 * Receipts written before the decision/target_id/reason lines (F8-10) carry only `outcome`; before F9b-4 none carried the
 * workspace. Both read: the decision comes from `outcome`, the target from the routing JSON or the detail line, the workspace
 * from the receipt's `workspace:` line, else the handled contribution's `domain_hint` (when `handledDir` is given and the file
 * is still there), else it is left out.
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ContributionReceipt, ContributionDecision } from "@wolfpack/protocol";

const TAIL = /-([0-9a-f]{10})\.md$/;
const DECISIONS = new Set<string>(["create", "merge", "reject", "parked"]);

export interface ReceiptPageOptions {
  /** Page size (default 200, at most 500). */
  limit?: number;
  /** The `next` of the previous page: receipts after this id. */
  cursor?: string;
  /** Where handled contributions are kept (`<lane>/_processed`), used only to name the workspace of an old receipt. */
  handledDir?: string;
}

export interface ReceiptPage {
  receipts: ContributionReceipt[];
  next?: string;
}

const one = (s: string | undefined): string | undefined => (s && s.length > 0 ? s : undefined);

function frontmatter(raw: string): { fields: Record<string, string>; detail: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) return null;
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0 && !(line.slice(0, i) in fields)) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { fields, detail: m[2]!.trim() };
}

/** One receipt file as a typed receipt; null only when the file name is not a receipt name. An unclassifiable file reads as `parked` with the reason. */
export function parseReceipt(stem: string, raw: string, handledDomain?: string): ContributionReceipt | null {
  const t = TAIL.exec(`${stem}.md`);
  const fm = frontmatter(raw);
  if (!t) return null;
  // A receipt this reader cannot classify is shown, not dropped: it reads as parked (nothing is known to be written), so no topic is retired on it.
  const unreadable = (why: string): ContributionReceipt => ({
    id: stem,
    denTopicId: stem.replace(/-[0-9a-f]{10}$/, ""),
    hashTag: t[1]!,
    decision: "parked",
    reason: why,
  });
  if (!fm) return unreadable("unreadable receipt: no frontmatter");
  const { fields: f, detail } = fm;
  const outcome = f.outcome ?? "";
  const decision: ContributionDecision | undefined = DECISIONS.has(f.decision ?? "")
    ? (f.decision as ContributionDecision)
    : DECISIONS.has(outcome)
      ? (outcome as ContributionDecision)
      : outcome === "unclassified"
        ? "parked" // waiting for a domain: nothing was written, the contribution is held
        : undefined;
  if (!decision) return unreadable(`unreadable receipt: unknown outcome ${JSON.stringify(outcome.slice(0, 40))}`);

  let routed: string[] = [];
  try {
    const r = JSON.parse(f.routing || "{}") as { target?: unknown; targets?: unknown };
    if (Array.isArray(r.targets)) routed = r.targets.filter((x): x is string => typeof x === "string" && x.length > 0);
    else if (typeof r.target === "string" && r.target) routed = [r.target];
  } catch {
    routed = [];
  }
  const written = decision === "create" || decision === "merge";
  const targetId = one(f.target_id) ?? (written ? (/^kb-\S+$/.test(detail) ? detail : routed[0]) : routed[0]);
  const targets = routed.length ? routed : targetId && written ? [targetId] : [];
  const pendingDomain = outcome === "unclassified" ? /pending domain:\s*(\S+)/.exec(detail)?.[1] : undefined;
  const reason = (
    decision === "reject" ? (one(f.reason) ?? one(detail)) : decision === "parked" ? (one(f.reason) ?? one(detail.split("\n")[0]?.trim())) : undefined
  )?.slice(0, 300);

  const workspace = one(f.workspace) ?? pendingDomain ?? handledDomain;
  return {
    id: stem,
    denTopicId: stem.replace(/-[0-9a-f]{10}$/, ""),
    hashTag: t[1]!,
    ...(workspace ? { workspace } : {}),
    decision,
    ...(targetId ? { targetId } : {}),
    ...(targets.length ? { targets } : {}),
    ...(reason ? { reason } : {}),
    ...(one(f.processed) ? { processed: f.processed } : {}),
  };
}

async function handledDomain(dir: string | undefined, stem: string): Promise<string | undefined> {
  if (!dir) return undefined;
  try {
    const fm = frontmatter(await readFile(join(dir, `${stem}.md`), "utf-8"));
    return one(fm?.fields.domain_hint);
  } catch {
    return undefined;
  }
}

/** One page of a wolf's receipts, in receipt-id order. A missing directory is an empty page. */
export async function readReceiptPage(dir: string, opts: ReceiptPageOptions = {}): Promise<ReceiptPage> {
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 200)));
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { receipts: [] };
  }
  const stems = names
    .filter((n) => TAIL.test(n) && !n.startsWith("."))
    .map((n) => n.slice(0, -3))
    .filter((s) => opts.cursor === undefined || s > opts.cursor)
    .sort();
  const page = stems.slice(0, limit);
  const receipts: ContributionReceipt[] = [];
  for (const stem of page) {
    try {
      const raw = await readFile(join(dir, `${stem}.md`), "utf-8");
      const hasWorkspace = /^workspace:/m.test(raw);
      const r = parseReceipt(stem, raw, hasWorkspace ? undefined : await handledDomain(opts.handledDir, stem));
      if (r) receipts.push(r);
    } catch {
      /* a receipt that vanished or cannot be read is left out of the page */
    }
  }
  return { receipts, ...(stems.length > limit ? { next: page[page.length - 1] } : {}) };
}

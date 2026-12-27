/**
 * GET /v1/kb/commits: the commit list (work-wolfpack-oaAwox1, ADR 0013). A commit is one recorded batch of one workspace in the revision
 * log (kb-revisions `commits`). The ledger adds who and why: an owner management batch writes `entry_managed` lines whose `revision`
 * names a file the same batch created, so a commit that touched that path takes the line's actor, reason and action.
 * The per-domain batch counter `c` is the first revision of the batch (the commit id is `<domain>:<c>`).
 * Order: newest first by (time, domain, first revision). The cursor is the last item's position in that order.
 */
import { readLedger } from "@wolfpack/kb-curate/librarian";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { KbCommitRefV1 } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import type { KbRevisions } from "./kb-revisions.js";

type Managed = { domain: string; entryId: string; actor: string; reason: string; action: KbCommitRefV1["action"]; revision?: string };

const key = (ts: number, domain: string, c: number) => `${ts}.${c}.${domain}`;
const parseCursor = (cursor: string): { ts: number; c: number; domain: string } => {
  const m = /^(\d{1,16})\.(\d{1,15})\.([a-z0-9][a-z0-9-]*)$/.exec(cursor);
  if (!m) throw new HubError("invalid_request", "malformed cursor");
  return { ts: Number(m[1]), c: Number(m[2]), domain: m[3]! };
};
/** > 0 when a sorts after b in the newest-first order (i.e. a is older). */
const after = (a: { ts: number; domain: string; c: number }, b: { ts: number; domain: string; c: number }) =>
  a.ts !== b.ts ? b.ts - a.ts : a.domain !== b.domain ? (a.domain < b.domain ? 1 : -1) : b.c - a.c;

export function listKbCommits(
  revisions: KbRevisions,
  roots: KbRoots,
  domains: readonly string[],
  q: { limit: number; cursor?: string },
  /** Owners only: the reason is owner-written text, as sensitive as the owner-only history route. */
  showReason: boolean,
): { items: KbCommitRefV1[]; next: string | null } {
  const cur = q.cursor === undefined ? undefined : parseCursor(q.cursor);
  const all: { ts: number; domain: string; c: number; rows: { rev: number; path: string; op: "create" | "update" | "delete" }[] }[] = [];
  for (const domain of domains) {
    let cs;
    try {
      cs = revisions.commits(domain);
    } catch (e) {
      if (e instanceof HubError && e.code === "not_found") continue; // a domain folder with no revision log yet
      throw e;
    }
    for (const c of cs) all.push({ ts: c.ts, domain, c: c.c, rows: c.rows });
  }
  all.sort(after);
  const rest = cur ? all.filter((x) => after(x, cur) > 0) : all;
  const page = rest.slice(0, q.limit);
  const managed: Managed[] = page.length
    ? (readLedger(roots) as unknown as { t: string }[]).filter((e): e is Managed & { t: string } => e.t === "entry_managed")
    : [];
  const items = page.map((x): KbCommitRefV1 => {
    const paths = new Set(x.rows.map((r) => r.path));
    const hits = managed.filter((m) => m.revision !== undefined && paths.has(m.revision) && x.rows.some((r) => r.path === m.revision && r.op === "create"));
    const first = hits[0];
    const ids = [...new Set(hits.map((h) => h.entryId))];
    return {
      commit: `${x.domain}:${x.c}`,
      domain: x.domain,
      at: new Date(x.ts).toISOString(),
      message: first
        ? `${first.action} ${ids.join(", ")}${showReason ? `: ${first.reason}` : ""}`
        : `${x.rows.length} file${x.rows.length === 1 ? "" : "s"} changed`,
      revisions: { from: x.rows[0]!.rev, to: x.rows[x.rows.length - 1]!.rev },
      files: x.rows.map((r) => ({ path: r.path, op: r.op })),
      ...(first ? { action: first.action, actor: first.actor, ...(showReason ? { reason: first.reason } : {}) } : {}),
    };
  });
  const last = page[page.length - 1];
  return { items, next: rest.length > page.length && last ? key(last.ts, last.domain, last.c) : null };
}

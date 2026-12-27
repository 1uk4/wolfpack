/**
 * Owner KB management (design 09 §11, work-wolfpack-O8OuSQ8): retire, move, delete (purge), restore and history.
 *
 * Every mutating call builds ONE POST /v1/kb/commits-style batch and hands it to the KB writer queue, so it is crash-atomic (journal) and
 * CAS-checked (prevHash) like every other KB write. Without `confirm` the batch is only described (a preview): nothing is written.
 *
 * Preview and confirm: the preview returns a `hash` per entry (sha256 of the file the action reads). A confirm must send them back in
 * `expect`; when the file changed since the preview the answer is 409 `changed_since_preview` and nothing is written. The batch is
 * built from a fresh read with prevHash, so a write that lands between the build and the queue turn is a stale-write 409 too.
 *
 * The batch holds the versions/ snapshot of the prior text, the file moves, RETIRED.md, and `entry_managed` ledger lines with actor,
 * reason and the revision that restores the prior content. The section membership follows the commit's own post-step (same writer turn).
 */
import { join } from "node:path";
import {
  anchorOf,
  listRetired,
  listVersions,
  liveText,
  planRetiredFiles,
  readLedger,
  readRetired,
  readSectionIndex,
  readSections,
  renderRetiredIndexText,
} from "@wolfpack/kb-curate/librarian";
import { contentHash, ev, type KbRoots } from "@wolfpack/kb-store/shared";
import { declaredWorkspaces } from "../../ports/pack-file.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import type {
  Actor,
  KbChange,
  KbCommitRequest,
  KbCommitResponse,
  KbDeleteRequest,
  KbHistoryResponse,
  KbManageRefusal,
  KbManageResponse,
  KbMoveRequest,
  KbRestoreRequest,
  KbRetireRequest,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";

const ID = /^kb-(.+)-([0-9A-Za-z]{7})$/;
type Action = KbManageResponse["action"];
type Append = Extract<KbChange, { op: "append" }>;

export interface KbManageOptions {
  /** The hub data dir: its pack.yaml `workspaces` are the declared domains. */
  dataDir: string;
  roots: KbRoots;
  commit: (actor: Actor, req: KbCommitRequest) => Promise<KbCommitResponse>;
  now?: () => Date;
  files?: SyncFilePort;
}

const refuse = (kind: KbManageRefusal, msg: string): never => {
  throw new HubError("conflict", msg, { kind });
};

const names = (files: SyncFilePort, d: string): string[] => (files.exists(d) ? files.list(d).filter((n) => n.endsWith(".md") && !n.startsWith(".")) : []);

/** Fold every append op into ONE ledger append (the batch's single audit write). */
function mergeAppends(changes: KbChange[]): KbChange[] {
  const lines = changes.flatMap((c) => (c.op === "append" ? c.lines : []));
  const rest = changes.filter((c) => c.op !== "append");
  return lines.length ? [...rest, { op: "append", domain: "_den", path: "ledger/events.jsonl", lines } as Append] : rest;
}

export function createKbManage(o: KbManageOptions) {
  const { roots } = o;
  const files = o.files ?? createSyncFilePort();
  const now = o.now ?? (() => new Date());
  const declared = () => declaredWorkspaces(o.dataDir);
  const abs = (domain: string, path: string) => join(roots.kbBase, "domains", domain, ...path.split("/"));
  const read = (domain: string, path: string): string | null => (files.exists(abs(domain, path)) ? (files.read(abs(domain, path)) ?? null) : null);

  function domainOf(id: string): string {
    const m = ID.exec(id);
    if (!m) throw new HubError("invalid_request", `not an entry id: ${id}`);
    if (!Object.hasOwn(declared(), m[1])) throw new HubError("invalid_request", `domain ${m[1]} is not declared (no pack.yaml workspace of that name)`);
    return m[1];
  }
  /** A fresh versions/ file name for the entry (never an existing one). */
  function versionName(domain: string, id: string, suffix: string): string {
    let ms = now().getTime();
    for (;;) {
      const name = new Date(ms).toISOString().replace(/:/g, "-") + suffix;
      if (!files.exists(abs(domain, `versions/${id}/${name}.md`))) return name;
      ms++;
    }
  }
  const create = (domain: string, path: string, content: string): KbChange => ({
    op: "create",
    domain,
    path,
    content,
    contentHash: contentHash(content),
    prevHash: null,
  });
  const upsert = (domain: string, path: string, content: string): KbChange => {
    const prev = read(domain, path);
    return prev === null
      ? create(domain, path, content)
      : { op: "update", domain, path, content, contentHash: contentHash(content), prevHash: contentHash(prev) };
  };
  const drop = (domain: string, path: string): KbChange => ({ op: "delete", domain, path, contentHash: null, prevHash: contentHash(read(domain, path) ?? "") });
  /** RETIRED.md of the domain: written with `text`, or removed when nothing is left (null). */
  const retiredIndex = (domain: string, text: string | null): KbChange[] =>
    text === null ? (files.exists(abs(domain, "RETIRED.md")) ? [drop(domain, "RETIRED.md")] : []) : [upsert(domain, "RETIRED.md", text)];
  const retiredIndexWithout = (domain: string, ids: Set<string>): KbChange[] => {
    const rows = listRetired(roots, domain).filter((r) => !ids.has(r.id));
    return retiredIndex(domain, rows.length ? renderRetiredIndexText(domain, rows) : null);
  };
  const sectionOf = (id: string, text: string | null): string =>
    (text && /^section:[ \t]*["']?([^"'\s]+)/m.exec(/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "")?.[1]) || readSectionIndex(roots).get(id) || "";
  /** The live entry (other than `except`) of the domain that holds this anchor. */
  function anchorHolder(domain: string, key: string, except: string): string | undefined {
    for (const f of names(files, abs(domain, "entries")).sort()) {
      if (f === `${except}.md`) continue;
      const t = read(domain, `entries/${f}`);
      if (t !== null && anchorOf(t) === key) return f.slice(0, -3);
    }
    return undefined;
  }
  /** 409 changed_since_preview when a confirm's hash is not the file's hash now. */
  function checkExpect(b: { confirm?: boolean; expect?: Record<string, string> }, id: string, hash: string): void {
    if (b.confirm === true && b.expect?.[id] !== hash) refuse("changed_since_preview", `${id} changed since the preview; preview again`);
  }

  const audit = (
    actor: Actor,
    action: Action,
    entryId: string,
    domain: string,
    reason: string,
    x: { revision?: string; to?: string; from?: string } = {},
  ): KbChange => ({
    op: "append",
    domain: "_den",
    path: "ledger/events.jsonl",
    lines: [JSON.stringify(ev.entryManaged({ action, entryId, domain, actor: `${actor.kind}:${actor.id}`, reason, ...x }))],
  });

  async function finish(
    actor: Actor,
    action: Action,
    b: { reason: string; confirm?: boolean },
    changes: KbChange[],
    entries: KbManageResponse["entries"],
    sections: string[],
    notes: string[] = [],
    brokenLinks?: string[],
  ): Promise<KbManageResponse> {
    const merged = mergeAppends(changes);
    const files = merged.map((c) => ({ domain: c.domain, path: c.path, op: c.op }));
    const base = { action, reason: b.reason, entries, files, sections: [...new Set(sections.filter(Boolean))], notes, ...(brokenLinks ? { brokenLinks } : {}) };
    if (b.confirm !== true) return { status: "preview", ...base };
    await o.commit(actor, { changes: merged });
    return { status: "applied", ...base };
  }

  return {
    async retire(actor: Actor, b: KbRetireRequest): Promise<KbManageResponse> {
      const changes: KbChange[] = [];
      const entries: KbManageResponse["entries"] = [];
      const sections: string[] = [];
      const byDomain = new Map<string, Array<{ entryId: string; text: string }>>();
      for (const id of [...new Set(b.ids)]) {
        const domain = domainOf(id);
        const text = read(domain, `entries/${id}.md`);
        if (text === null) throw new HubError("not_found", `no live entry ${id}`);
        const hash = contentHash(text);
        checkExpect(b, id, hash);
        const key = anchorOf(text);
        if (key && !b.force) refuse("anchored", `${id} is anchored (${key}); pass force to retire it`);
        const rev = `versions/${id}/${versionName(domain, id, "-retired")}.md`;
        changes.push(create(domain, rev, text), audit(actor, "retire", id, domain, b.reason, { revision: rev }));
        sections.push(sectionOf(id, text));
        entries.push({ id, domain, restoreFrom: rev, hash });
        byDomain.set(domain, [...(byDomain.get(domain) ?? []), { entryId: id, text }]);
      }
      for (const [domain, items] of byDomain) {
        const plan = planRetiredFiles(roots, domain, items, { reason: b.reason, at: now().toISOString() });
        for (const f of plan.files) changes.push(upsert(domain, f.path, f.text));
        changes.push(...retiredIndex(domain, plan.indexText));
        for (const i of items) changes.push(drop(domain, `entries/${i.entryId}.md`));
      }
      return finish(actor, "retire", b, changes, entries, sections);
    },

    async move(actor: Actor, b: KbMoveRequest): Promise<KbManageResponse> {
      const from = domainOf(b.id);
      const text = read(from, `entries/${b.id}.md`);
      if (text === null) throw new HubError("not_found", `no live entry ${b.id}`);
      const hash = contentHash(text);
      checkExpect(b, b.id, hash);
      const toDomain = b.toDomain ?? from;
      if (!Object.hasOwn(declared(), toDomain))
        throw new HubError("invalid_request", `domain ${toDomain} is not declared (no pack.yaml workspace of that name)`);
      const cross = toDomain !== from;
      const current = sectionOf(b.id, text);
      if (!cross && b.toSection === current) refuse("no_change", `${b.id} is already in ${current}`);
      if (b.toSection !== undefined) {
        if (!b.toSection.startsWith(`sec-${toDomain}-`)) throw new HubError("invalid_request", `section ${b.toSection} does not belong to ${toDomain}`);
        const tree = readSections(roots);
        if (tree.length && !tree.some((s) => String(s.id) === b.toSection)) throw new HubError("invalid_request", `no section ${b.toSection}`);
      }
      // The writer queue wants kb-<domain>-<suffix> in domain <domain>, so a cross-workspace move keeps the 7-character suffix and changes the prefix.
      const newId = cross ? `kb-${toDomain}-${ID.exec(b.id)![2]}` : b.id;
      if (cross) {
        if (read(toDomain, `entries/${newId}.md`) !== null) refuse("id_clash", `${toDomain} already has ${newId}`);
        const key = anchorOf(text);
        const holder = key ? anchorHolder(toDomain, key, newId) : undefined;
        if (key && holder) refuse("anchor_clash", `anchor ${key} is held by ${holder} in ${toDomain}`);
      }
      const next = text.replace(/^---\n([\s\S]*?)\n---/, (_all, head: string) => {
        let h = head;
        if (cross) h = h.replace(/^id:.*$/m, `id: ${newId}`).replace(/^domain:.*$/m, `domain: ${toDomain}`);
        if (b.toSection !== undefined) h = /^section:/m.test(h) ? h.replace(/^section:.*$/m, `section: ${b.toSection}`) : `${h}\nsection: ${b.toSection}`;
        else if (cross) h = h.replace(/^section:.*\n?/m, "").replace(/\n$/, "");
        return `---\n${h}\n---`;
      });
      const rev = `versions/${b.id}/${versionName(from, b.id, "-moved")}.md`;
      const changes: KbChange[] = [create(from, rev, text)];
      let broken: string[] | undefined;
      if (!cross) {
        changes.push(upsert(from, `entries/${b.id}.md`, next), audit(actor, "move", b.id, from, b.reason, { revision: rev, to: b.toSection }));
      } else {
        changes.push(create(toDomain, `entries/${newId}.md`, next), drop(from, `entries/${b.id}.md`));
        changes.push(audit(actor, "move", b.id, from, b.reason, { revision: rev, to: newId }), audit(actor, "move", newId, toDomain, b.reason, { from: b.id }));
        broken = [];
        for (const d of Object.keys(declared())) {
          for (const f of names(files, abs(d, "entries")).sort()) {
            if (f === `${b.id}.md`) continue;
            if ((read(d, `entries/${f}`) ?? "").includes(`[[${b.id}`)) broken.push(f.slice(0, -3));
          }
        }
      }
      const notes = cross
        ? [
            `the id changes: ${b.id} becomes ${newId} (the suffix is kept, the prefix names the workspace)`,
            ...(broken?.length
              ? [`${broken.length} entr${broken.length === 1 ? "y links" : "ies link"} to the old id; links are not rewritten and will break`]
              : []),
          ]
        : [];
      return finish(actor, "move", b, changes, [{ id: b.id, domain: from, newId, restoreFrom: rev, hash }], [current, b.toSection ?? ""], notes, broken);
    },

    async delete(actor: Actor, b: KbDeleteRequest): Promise<KbManageResponse> {
      const changes: KbChange[] = [];
      const entries: KbManageResponse["entries"] = [];
      const gone = new Map<string, Set<string>>();
      for (const id of [...new Set(b.ids)]) {
        const domain = domainOf(id);
        const text = readRetired(roots, domain, id);
        if (text === null) refuse("not_retired", `${id} is not retired: only a retired entry can be purged (retire it first)`);
        const hash = contentHash(text!);
        checkExpect(b, id, hash);
        const rev = `versions/${id}/${versionName(domain, id, "-purged")}.md`;
        changes.push(create(domain, rev, text!), drop(domain, `retired/${id}.md`), audit(actor, "delete", id, domain, b.reason, { revision: rev }));
        entries.push({ id, domain, restoreFrom: rev, hash });
        gone.set(domain, (gone.get(domain) ?? new Set()).add(id));
      }
      for (const [domain, ids] of gone) changes.push(...retiredIndexWithout(domain, ids));
      return finish(actor, "delete", b, changes, entries, []);
    },

    /**
     * Restore from `retired` or from a versions/<id>/<from>.md file. The live text comes back exactly: a specific versions file is taken
     * byte for byte; `retired` or a `-purged` snapshot (both hold the RETIRED text) use the latest `-retired` snapshot (the exact live
     * bytes taken at retire) when one exists, else the retired text with the retire keys dropped. Never a live entry that says retired.
     */
    async restore(actor: Actor, b: KbRestoreRequest): Promise<KbManageResponse> {
      const domain = domainOf(b.id);
      const fromRetired = b.from === "retired";
      const source = fromRetired ? readRetired(roots, domain, b.id) : read(domain, `versions/${b.id}/${b.from}.md`);
      if (source === null) throw new HubError("not_found", fromRetired ? `${b.id} is not retired` : `no version ${b.from} of ${b.id}`);
      const hash = contentHash(source);
      checkExpect(b, b.id, hash);
      let content = source;
      let rev = fromRetired ? `retired/${b.id}.md` : `versions/${b.id}/${b.from}.md`;
      if (fromRetired || b.from.endsWith("-purged")) {
        const snap = listVersions(roots, domain, b.id)
          .filter((v) => v.timestamp.endsWith("-retired"))
          .pop();
        const snapText = snap ? read(domain, `versions/${b.id}/${snap.timestamp}.md`) : null;
        if (snap && snapText !== null) {
          content = snapText;
          rev = `versions/${b.id}/${snap.timestamp}.md`;
        } else content = liveText(source);
      }
      if (/^status:[ \t]*retired[ \t]*$/m.test(/^---\n([\s\S]*?)\n---/.exec(content)?.[1] ?? "")) content = liveText(content);
      if (read(domain, `entries/${b.id}.md`) !== null) refuse("id_clash", `a live entry already has the id ${b.id}`);
      const key = anchorOf(content);
      const holder = key ? anchorHolder(domain, key, b.id) : undefined;
      if (key && holder) refuse("anchor_clash", `anchor ${key} is held by ${holder}`);
      const changes: KbChange[] = [create(domain, `entries/${b.id}.md`, content)];
      if (files.exists(abs(domain, `retired/${b.id}.md`))) changes.push(drop(domain, `retired/${b.id}.md`), ...retiredIndexWithout(domain, new Set([b.id])));
      changes.push(audit(actor, "restore", b.id, domain, b.reason, { revision: rev }));
      return finish(actor, "restore", b, changes, [{ id: b.id, domain, restoreFrom: rev, hash }], [sectionOf(b.id, content)]);
    },

    /** Versions of the id, and the ledger events of the id and of every id it had before or after a cross-workspace move. */
    history(id: string): KbHistoryResponse {
      const domain = domainOf(id);
      const state = files.exists(abs(domain, `entries/${id}.md`)) ? "live" : files.exists(abs(domain, `retired/${id}.md`)) ? "retired" : "gone";
      type Ev = { t: string; at: string; entryId?: string; actor?: string; reason?: string; action?: string; revision?: string; to?: string; from?: string };
      const all = readLedger(roots) as unknown as Ev[];
      const ids = new Set([id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const e of all) {
          if (e.t !== "entry_managed" || e.action !== "move") continue;
          const link =
            e.entryId && ids.has(e.entryId)
              ? e.to && ID.test(e.to)
                ? e.to
                : e.from
              : e.to && ids.has(e.to)
                ? e.entryId
                : e.from && ids.has(e.from)
                  ? e.entryId
                  : undefined;
          if (link && ID.test(link) && !ids.has(link)) {
            ids.add(link);
            grew = true;
          }
        }
      }
      const events = all.flatMap((e) => {
        if (!e.entryId || !ids.has(e.entryId) || !["entry_managed", "entry_retired", "entry_written"].includes(e.t)) return [];
        return [
          {
            at: e.at,
            t: e.t,
            entryId: e.entryId,
            ...(e.actor ? { actor: e.actor } : {}),
            ...(e.reason ? { reason: e.reason } : {}),
            ...(e.action ? { action: e.action } : {}),
            ...(e.revision ? { revision: e.revision } : {}),
          },
        ];
      });
      return { id, ids: [...ids], domain, state, versions: listVersions(roots, domain, id).map((v) => ({ name: v.timestamp, size: v.size })), events };
    },
  };
}

/**
 * Owner KB management (design 09 §11, work-wolfpack-O8OuSQ8): retire, move, delete (purge), restore and history.
 *
 * Every mutating call builds ONE POST /v1/kb/commits-style batch and hands it to the KB writer queue, so it is crash-atomic (journal) and
 * CAS-checked (prevHash) like every other KB write. Without `confirm` the batch is only described (a preview): nothing is written.
 * The batch holds the versions/ snapshot of the prior text, the file moves, RETIRED.md, and one `entry_managed` ledger line with actor,
 * reason and the revision that restores the prior content. The section membership follows the commit's own post-step (same writer turn).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { anchorOf, listRetired, listVersions, liveText, planRetiredFiles, readLedger, readRetired, readSectionIndex, renderRetiredIndexText } from "@wolfpack/kb/librarian";
import { contentHash, ev, readDomainRegistry, type KbRoots } from "@wolfpack/kb/shared";
import type { Actor, KbChange, KbCommitRequest, KbCommitResponse, KbDeleteRequest, KbHistoryResponse, KbManageRefusal, KbManageResponse, KbMoveRequest, KbRestoreRequest, KbRetireRequest } from "@wolfpack/protocol";
import { HubError } from "./errors.js";

const ID = /^kb-(.+)-([0-9A-Za-z]{7})$/;
type Action = KbManageResponse["action"];

export interface KbManageOptions {
  roots: KbRoots;
  commit: (actor: Actor, req: KbCommitRequest) => Promise<KbCommitResponse>;
  now?: () => Date;
}

const refuse = (kind: KbManageRefusal, msg: string): never => {
  throw new HubError("conflict", msg, { kind });
};

export function createKbManage(o: KbManageOptions) {
  const { roots } = o;
  const now = o.now ?? (() => new Date());
  const declared = () => readDomainRegistry(roots.kbBase);
  const abs = (domain: string, path: string) => join(roots.kbBase, "domains", domain, ...path.split("/"));
  const read = (domain: string, path: string): string | null => (existsSync(abs(domain, path)) ? readFileSync(abs(domain, path), "utf-8") : null);

  function domainOf(id: string): string {
    const m = ID.exec(id);
    if (!m) throw new HubError("invalid_request", `not an entry id: ${id}`);
    if (!Object.hasOwn(declared(), m[1])) throw new HubError("invalid_request", `domain ${m[1]} is not declared (domains.yaml)`);
    return m[1];
  }
  /** A fresh versions/ file name for the entry (never an existing one). */
  function versionName(domain: string, id: string, suffix: string): string {
    let ms = now().getTime();
    for (;;) {
      const name = new Date(ms).toISOString().replace(/:/g, "-") + suffix;
      if (!existsSync(abs(domain, `versions/${id}/${name}.md`))) return name;
      ms++;
    }
  }
  const create = (domain: string, path: string, content: string): KbChange => ({ op: "create", domain, path, content, contentHash: contentHash(content), prevHash: null });
  const upsert = (domain: string, path: string, content: string): KbChange => {
    const prev = read(domain, path);
    return prev === null ? create(domain, path, content) : { op: "update", domain, path, content, contentHash: contentHash(content), prevHash: contentHash(prev) };
  };
  const drop = (domain: string, path: string): KbChange => ({ op: "delete", domain, path, contentHash: null, prevHash: contentHash(read(domain, path) ?? "") });
  /** RETIRED.md for the domain after `rows` are what is retired: written, or removed when nothing is left. */
  const retiredIndex = (domain: string, text: string | null): KbChange[] => (text === null ? (existsSync(abs(domain, "RETIRED.md")) ? [drop(domain, "RETIRED.md")] : []) : [upsert(domain, "RETIRED.md", text)]);
  const sectionOf = (id: string, text: string | null): string =>
    (text && /^section:[ \t]*["']?([^"'\s]+)/m.exec(/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "")?.[1]) || readSectionIndex(roots).get(id) || "";

  const audit = (actor: Actor, action: Action, entryId: string, domain: string, reason: string, revision?: string, to?: string): KbChange => ({
    op: "append",
    domain: "_den",
    path: "ledger/events.jsonl",
    lines: [JSON.stringify(ev.entryManaged({ action, entryId, domain, actor: `${actor.kind}:${actor.id}`, reason, ...(revision ? { revision } : {}), ...(to ? { to } : {}) }))],
  });

  async function finish(actor: Actor, action: Action, b: { reason: string; confirm?: boolean }, changes: KbChange[], entries: KbManageResponse["entries"], sections: string[], notes: string[] = []): Promise<KbManageResponse> {
    const files = changes.map((c) => ({ domain: c.domain, path: c.path, op: c.op }));
    const base = { action, reason: b.reason, entries, files, sections: [...new Set(sections.filter(Boolean))], notes };
    if (b.confirm !== true) return { status: "preview", ...base };
    await o.commit(actor, { changes });
    return { status: "applied", ...base };
  }

  return {
    async retire(actor: Actor, b: KbRetireRequest): Promise<KbManageResponse> {
      const ids = [...new Set(b.ids)];
      const changes: KbChange[] = [];
      const entries: KbManageResponse["entries"] = [];
      const sections: string[] = [];
      const lines: KbChange[] = [];
      const byDomain = new Map<string, Array<{ entryId: string; text: string }>>();
      for (const id of ids) {
        const domain = domainOf(id);
        const text = read(domain, `entries/${id}.md`);
        if (text === null) throw new HubError("not_found", `no live entry ${id}`);
        const key = anchorOf(text);
        if (key && !b.force) refuse("anchored", `${id} is anchored (${key}); pass force to retire it`);
        const name = versionName(domain, id, "-retired");
        changes.push(create(domain, `versions/${id}/${name}.md`, text));
        sections.push(sectionOf(id, text));
        entries.push({ id, domain, restoreFrom: `versions/${id}/${name}.md` });
        lines.push(audit(actor, "retire", id, domain, b.reason, `versions/${id}/${name}.md`));
        byDomain.set(domain, [...(byDomain.get(domain) ?? []), { entryId: id, text }]);
      }
      for (const [domain, items] of byDomain) {
        const plan = planRetiredFiles(roots, domain, items, { reason: b.reason, at: now().toISOString() });
        for (const f of plan.files) changes.push(upsert(domain, f.path, f.text));
        changes.push(...retiredIndex(domain, plan.indexText));
        for (const i of items) changes.push(drop(domain, `entries/${i.entryId}.md`));
      }
      return finish(actor, "retire", b, [...changes, ...lines.flatMap((l) => (l.op === "append" ? [l] : []))].reduce(mergeAppends, []), entries, sections);
    },

    async move(actor: Actor, b: KbMoveRequest): Promise<KbManageResponse> {
      const from = domainOf(b.id);
      const text = read(from, `entries/${b.id}.md`);
      if (text === null) throw new HubError("not_found", `no live entry ${b.id}`);
      const toDomain = b.toDomain ?? from;
      if (!Object.hasOwn(declared(), toDomain)) throw new HubError("invalid_request", `domain ${toDomain} is not declared (domains.yaml)`);
      const suffix = ID.exec(b.id)![2];
      // The writer queue wants kb-<domain>-<suffix> in domain <domain>, so a cross-workspace move keeps the 7-character suffix and changes the prefix.
      const newId = toDomain === from ? b.id : `kb-${toDomain}-${suffix}`;
      if (toDomain !== from && read(toDomain, `entries/${newId}.md`) !== null) refuse("id_clash", `${toDomain} already has ${newId}`);
      const key = anchorOf(text);
      let next = text.replace(/^---\n([\s\S]*?)\n---/, (all, head: string) => {
        let h = head;
        if (toDomain !== from) h = h.replace(/^id:.*$/m, `id: ${newId}`).replace(/^domain:.*$/m, `domain: ${toDomain}`);
        if (b.toSection !== undefined) h = /^section:/m.test(h) ? h.replace(/^section:.*$/m, `section: ${b.toSection}`) : `${h}\nsection: ${b.toSection}`;
        else if (toDomain !== from) h = h.replace(/^section:.*\n?/m, "").replace(/\n$/, "");
        return `---\n${h}\n---`;
      });
      if (next === text) next = text;
      const name = versionName(from, b.id, "-moved");
      const rev = `versions/${b.id}/${name}.md`;
      const changes: KbChange[] = [create(from, rev, text)];
      if (toDomain === from) changes.push(upsert(from, `entries/${b.id}.md`, next));
      else {
        void key;
        changes.push(create(toDomain, `entries/${newId}.md`, next), drop(from, `entries/${b.id}.md`));
      }
      changes.push(audit(actor, "move", b.id, from, b.reason, rev, toDomain === from ? b.toSection : `${toDomain}/${newId}${b.toSection ? `#${b.toSection}` : ""}`));
      return finish(actor, "move", b, changes, [{ id: b.id, domain: from, newId, restoreFrom: rev }], [sectionOf(b.id, text), b.toSection ?? ""], toDomain === from ? [] : [`a move to another workspace keeps the 7-character suffix but the id prefix must name the workspace: ${b.id} becomes ${newId}`]);
    },

    async delete(actor: Actor, b: KbDeleteRequest): Promise<KbManageResponse> {
      const changes: KbChange[] = [];
      const entries: KbManageResponse["entries"] = [];
      const gone = new Map<string, Set<string>>();
      for (const id of [...new Set(b.ids)]) {
        const domain = domainOf(id);
        const text = readRetired(roots, domain, id);
        if (text === null) refuse("not_retired", `${id} is not retired: only a retired entry can be purged (retire it first)`);
        const name = versionName(domain, id, "-purged");
        const rev = `versions/${id}/${name}.md`;
        changes.push(create(domain, rev, text!), drop(domain, `retired/${id}.md`), audit(actor, "delete", id, domain, b.reason, rev));
        entries.push({ id, domain, restoreFrom: rev });
        gone.set(domain, (gone.get(domain) ?? new Set()).add(id));
      }
      for (const [domain, ids] of gone) {
        const rows = listRetired(roots, domain).filter((r) => !ids.has(r.id));
        changes.push(...retiredIndex(domain, rows.length ? renderRetiredIndexText(domain, rows) : null));
      }
      return finish(actor, "delete", b, changes.reduce(mergeAppends, []), entries, []);
    },

    async restore(actor: Actor, b: KbRestoreRequest): Promise<KbManageResponse> {
      const domain = domainOf(b.id);
      const fromRetired = b.from === "retired";
      const prior = fromRetired ? readRetired(roots, domain, b.id) : read(domain, `versions/${b.id}/${b.from}.md`);
      if (prior === null) throw new HubError("not_found", fromRetired ? `${b.id} is not retired` : `no version ${b.from} of ${b.id}`);
      // A retired file comes back as the live entry (retire keys dropped); a versions/ file comes back byte for byte.
      const content = fromRetired ? liveText(prior) : prior;
      if (read(domain, `entries/${b.id}.md`) !== null) refuse("id_clash", `a live entry already has the id ${b.id}`);
      const key = anchorOf(content);
      if (key) {
        for (const f of existsSync(abs(domain, "entries")) ? readdirNames(abs(domain, "entries")) : []) {
          if (f === `${b.id}.md`) continue;
          const t = read(domain, `entries/${f}`);
          if (t !== null && anchorOf(t) === key) refuse("anchor_clash", `anchor ${key} is held by ${f.slice(0, -3)}`);
        }
      }
      const rev = fromRetired ? `retired/${b.id}.md` : `versions/${b.id}/${b.from}.md`;
      const changes: KbChange[] = [create(domain, `entries/${b.id}.md`, content)];
      if (fromRetired) {
        changes.push(drop(domain, `retired/${b.id}.md`));
        const rows = listRetired(roots, domain).filter((r) => r.id !== b.id);
        changes.push(...retiredIndex(domain, rows.length ? renderRetiredIndexText(domain, rows) : null));
      }
      changes.push(audit(actor, "restore", b.id, domain, b.reason, rev));
      return finish(actor, "restore", b, changes, [{ id: b.id, domain, restoreFrom: rev }], [sectionOf(b.id, content)]);
    },

    history(id: string): KbHistoryResponse {
      const domain = domainOf(id);
      const state = existsSync(abs(domain, `entries/${id}.md`)) ? "live" : existsSync(abs(domain, `retired/${id}.md`)) ? "retired" : "gone";
      const events = readLedger(roots).flatMap((e) => {
        const x = e as { t: string; at: string; entryId?: string; actor?: string; reason?: string; action?: string; revision?: string };
        if (x.entryId !== id || !["entry_managed", "entry_retired", "entry_written"].includes(x.t)) return [];
        return [{ at: x.at, t: x.t, ...(x.actor ? { actor: x.actor } : {}), ...(x.reason ? { reason: x.reason } : {}), ...(x.action ? { action: x.action } : {}), ...(x.revision ? { revision: x.revision } : {}) }];
      });
      return { id, domain, state, versions: listVersions(roots, domain, id).map((v) => ({ name: v.timestamp, size: v.size })), events };
    },
  };
}

import { readdirSync } from "node:fs";
const readdirNames = (d: string): string[] => readdirSync(d).filter((n) => n.endsWith(".md") && !n.startsWith("."));

/** Fold every append op into ONE ledger append (the batch's single audit write). */
function mergeAppends(acc: KbChange[], c: KbChange): KbChange[] {
  if (c.op !== "append") return [...acc, c];
  const i = acc.findIndex((x) => x.op === "append");
  if (i < 0) return [...acc, c];
  const a = acc[i] as Extract<KbChange, { op: "append" }>;
  const copy = [...acc];
  copy[i] = { ...a, lines: [...a.lines, ...c.lines] };
  return copy;
}

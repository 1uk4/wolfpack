/**
 * `hubd work-compact --data-dir <dir> [--dry-run]` (F7-4): the ledger compaction that retires the old note and holder lines.
 *
 * The fold ignores `work.noted`, `work.bound` and `work.unbound` (decision 0067). This command makes that permanent: every
 * `work.noted` becomes a Record line on its item's `.md` (`- HH:MM [hub·note] text <!-- src:noted:<hash> -->`), then the three
 * kinds of line leave the ledger, which is replaced atomically. Owner-run, never at startup; it takes the work-writer lock, so it
 * refuses while a hub runs. The ledger is copied to `<dataDir>/backups/work-compact-<stamp>/` first.
 *
 * Crash order: the `.md` files are written first, the ledger last. The note id is a hash of (item, time, text), and a Record line
 * whose ids are already present is skipped, so a rerun after a crash appends nothing twice. Idempotent: a compacted ledger has no
 * such lines. A note the Record cannot take (the cap) stays in the ledger and is reported; the next run retries it.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { acquireWorkWriterLock } from "@wolfpack/engine";
import { commitWorkItem, loadWorkState, resolveWorkItem } from "@wolfpack/kb-store/client";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { HubError } from "../../server/errors.js";
import type { RecordLimits } from "@wolfpack/protocol";
import { appendRecordLines, type RecordLine } from "./work-writes.js";
import { recordLimitsOf } from "../workspaces/workspace-shapes.js";

export interface WorkCompaction {
  /** Old notes found. */
  notes: number;
  /** Record lines actually added (a line already present is skipped). */
  appended: number;
  /** Ledger lines removed (notes, bound, unbound). */
  dropped: number;
  /** Items whose Record was full: their notes stay in the ledger. */
  kept: string[];
  backup?: string;
}

interface Note {
  id: string;
  at: string;
  text: string;
  lineNo: number;
}

const noteId = (n: Note): string => `noted:${createHash("sha1").update(`${n.id}\n${n.at}\n${n.lineNo}\n${n.text}`).digest("hex").slice(0, 12)}`;

function recordLineOf(n: Note, lineMax: number): RecordLine {
  const text = n.text
    .replace(/<!--|-->/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const clipped = text.length > lineMax ? `${text.slice(0, lineMax - 1)}\u2026` : text;
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}))?/.exec(n.at);
  const at = m ? `${m[1]}T${m[2] ?? "00"}:${m[3] ?? "00"}:00.000Z` : "1970-01-01T00:00:00.000Z";
  return { at, src: "hub", kind: "note", text: clipped, ids: [noteId(n)] };
}

export function workCompact(o: { dataDir: string; dryRun?: boolean; now?: () => Date }, deps: { files?: SyncFilePort } = {}): WorkCompaction {
  const files = deps.files ?? createSyncFilePort();
  const readLedger = (file: string): string => {
    const text = files.read(file);
    if (text === undefined) throw new Error(`cannot read ${file}: no such file`); // callers check exists first
    return text;
  };
  const roots = hubRoots(o.dataDir);
  let lock: { release(): void };
  try {
    lock = acquireWorkWriterLock(o.dataDir);
  } catch (e) {
    throw new Error(`cannot run: a hub (or another writer) holds ${o.dataDir}; stop hubd first (${e instanceof Error ? e.message : String(e)})`);
  }
  try {
    const file = workLedgerFile(roots);
    const result: WorkCompaction = { notes: 0, appended: 0, dropped: 0, kept: [] };
    if (!files.exists(file)) return result;
    const raw = readLedger(file)
      .split("\n")
      .filter((l) => l.trim());
    const parsed = raw.map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    });
    const notes = new Map<string, Note[]>();
    parsed.forEach((ev, lineNo) => {
      if (ev?.type !== "work.noted") return;
      const n: Note = { id: String(ev.id), at: String(ev.at ?? ""), text: String(ev.text ?? ""), lineNo };
      if (!n.text.trim()) return;
      (notes.get(n.id) ?? notes.set(n.id, []).get(n.id)!).push(n);
    });
    const droppable = (ev: Record<string, unknown> | undefined) => ev?.type === "work.noted" || ev?.type === "work.bound" || ev?.type === "work.unbound";
    result.notes = [...notes.values()].reduce((a, ns) => a + ns.length, 0);

    const keepLines = new Set<number>(); // note lines whose item could not take them
    const state = loadWorkState(roots);
    const bodies = new Map<string, { item: NonNullable<ReturnType<typeof state.get>>; body: string }>();
    for (const [id, ns] of notes) {
      const item = state.get(id as never);
      if (!item) continue; // a deleted item: its notes go with it
      let body = resolveWorkItem(roots, item.domain as string, id)?.body ?? "";
      let added = 0;
      const limits: RecordLimits = recordLimitsOf(o.dataDir, String(item.domain), String(item.kind));
      for (let i = 0; i < ns.length; i += limits.linesPerCall) {
        const chunk = ns.slice(i, i + limits.linesPerCall);
        try {
          const r = appendRecordLines(
            body,
            String(item.kind),
            chunk.map((n) => recordLineOf(n, limits.lineMax)),
            undefined,
            limits,
          );
          body = r.body;
          added += r.added;
        } catch (e) {
          if (!(e instanceof HubError)) throw e;
          // the Record is full (or a line is unusable): keep these notes in the ledger for a later run
          for (const n of ns.slice(i)) keepLines.add(n.lineNo);
          result.kept.push(id);
          break;
        }
      }
      result.appended += added;
      if (added > 0) bodies.set(id, { item, body });
    }
    const out = raw.filter((_l, i) => !(droppable(parsed[i]) && (parsed[i]!.type !== "work.noted" || !keepLines.has(i))));
    result.dropped = raw.length - out.length;
    if (o.dryRun || result.dropped === 0) return result;

    const stamp = (o.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
    const backup = join(o.dataDir, "backups", `work-compact-${stamp}`);
    files.ensureDir(backup);
    files.copy(file, join(backup, "work-events.jsonl"));
    result.backup = backup;
    // The .md files this run rewrites are backed up too (the ledger copy alone cannot undo a Record rewrite).
    for (const { item } of bodies.values()) {
      const f = resolveWorkItem(roots, item.domain as string, String(item.id))?.filePath;
      if (f && files.exists(f)) files.copy(f, join(backup, `${String(item.id)}.md`));
    }
    for (const { item, body } of bodies.values()) commitWorkItem(roots, item, body); // the .md first
    files.replaceAtomic(file, out.join("\n") + (out.length ? "\n" : "")); // the ledger last
    // Dropped lines lower item revisions (a revision counts ledger writes): a new epoch makes every older ETag stop matching (decision 0065).
    files.remove(join(roots.denLocal, "work-epoch"));
    return result;
  } finally {
    lock.release();
  }
}

export function formatWorkCompact(r: WorkCompaction, dryRun: boolean): string[] {
  return [
    `work-compact${dryRun ? " (dry run, nothing written)" : ""}: ${r.notes} old note${r.notes === 1 ? "" : "s"} ${dryRun ? "would become" : "became"} Record lines (${r.appended} added, the rest already there); ${r.dropped} ledger line${r.dropped === 1 ? "" : "s"} ${dryRun ? "would be" : ""} dropped (notes, bound, unbound)`,
    ...r.kept.map((id) => `  ${id}: its Record is full; its notes stay in the ledger`),
    ...(r.backup ? [`  ledger backed up to ${r.backup}`] : []),
  ];
}

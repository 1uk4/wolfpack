/**
 * Hub-held workspace instructions and standards (decision 0119): one JSON file per document under
 * `<dataDir>/workspaces/<ws>/docs/` (`instructions.json`, `standard.<name>.json`) holding `{name, current, history}`.
 * Each document has its own revision; a write carries the revision it was based on. Delete is a tombstone revision.
 */
import { join } from "node:path";
import { createFileOpsPort, type FileOpsPort } from "../../ports/file-ops.js";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { INSTRUCTIONS_MAX_BYTES, INSTRUCTIONS_MAX_REVISIONS, InstructionsNameSchema, type WorkspaceDoc, type WorkspaceDocMeta } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { workspaceDocsDir } from "../../ports/layout.js";

/** The disk ports; tests may pass fakes. */
export interface WorkspaceDocsDeps { files: TextFilePort; ops: FileOpsPort }
const realDeps = (): WorkspaceDocsDeps => ({ files: createTextFilePort(), ops: createFileOpsPort() });

interface DocFile { name: string; current: WorkspaceDoc; history: WorkspaceDoc[] }

const fileOf = (dataDir: string, ws: string, name: string) => join(workspaceDocsDir(dataDir, ws), name === "instructions" ? "instructions.json" : `standard.${name}.json`);
const checkName = (name: string): void => {
  if (!InstructionsNameSchema.safeParse(name).success) throw new HubError("invalid_request", `document name "${name}" must be "instructions" or a lower-case standard name`);
};
const meta = ({ text: _t, ...m }: WorkspaceDoc): WorkspaceDocMeta => m;

const queues = new Map<string, Promise<unknown>>();
/** Serialise read-modify-write per file inside this process. */
function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

async function load(d: WorkspaceDocsDeps, dataDir: string, ws: string, name: string): Promise<DocFile | undefined> {
  const text = await d.files.read(fileOf(dataDir, ws, name));
  return text === undefined ? undefined : (JSON.parse(text) as DocFile);
}

/** The current document, tombstones included; undefined when never written. */
export async function getDoc(dataDir: string, ws: string, name: string, d: WorkspaceDocsDeps = realDeps()): Promise<WorkspaceDoc | undefined> {
  checkName(name);
  return (await load(d, dataDir, ws, name))?.current;
}

/** Newest first, at most 20 (the current one included). */
export async function listDocRevisions(dataDir: string, ws: string, name: string, d: WorkspaceDocsDeps = realDeps()): Promise<WorkspaceDoc[]> {
  checkName(name);
  const file = await load(d, dataDir, ws, name);
  if (!file) throw new HubError("not_found", `no document "${name}"`);
  return [...file.history].reverse();
}

/** The manifest: the instructions doc and every standard, tombstones left out. Text is included when `withText`. */
export async function listDocs(dataDir: string, ws: string, withText: boolean, d: WorkspaceDocsDeps = realDeps()): Promise<{ instructions: (WorkspaceDocMeta & { text?: string }) | null; standards: (WorkspaceDocMeta & { text?: string })[] }> {
  const files = (await d.ops.listIfExists(workspaceDocsDir(dataDir, ws))) ?? [];
  const shape = (d: WorkspaceDoc) => (withText ? d : meta(d));
  let instructions: (WorkspaceDocMeta & { text?: string }) | null = null;
  const standards: (WorkspaceDocMeta & { text?: string })[] = [];
  for (const f of files.sort()) {
    if (!f.endsWith(".json")) continue;
    let doc: DocFile;
    try {
      const text = await d.files.read(join(workspaceDocsDir(dataDir, ws), f));
      if (text === undefined) throw new Error("file vanished");
      doc = JSON.parse(text) as DocFile;
      if (!doc.current || typeof doc.name !== "string") throw new Error("not a document");
    } catch (e) {
      console.warn(`hubd: skipping unreadable workspace doc ${ws}/${f}: ${(e as Error).message}`);
      continue;
    }
    if (doc.current.deleted) continue;
    if (doc.name === "instructions") instructions = shape(doc.current);
    else standards.push(shape(doc.current));
  }
  return { instructions, standards };
}

async function commit(d: WorkspaceDocsDeps, dataDir: string, ws: string, name: string, based: number, actor: string, text: string, deleted: boolean): Promise<WorkspaceDoc> {
  checkName(name);
  if (new TextEncoder().encode(text).length > INSTRUCTIONS_MAX_BYTES) throw new HubError("invalid_request", `text is over ${INSTRUCTIONS_MAX_BYTES} bytes`);
  const file = fileOf(dataDir, ws, name);
  return locked(file, async () => {
    const cur = await load(d, dataDir, ws, name);
    const rev = cur?.current.revision ?? 0;
    if (deleted && (!cur || cur.current.deleted)) throw new HubError("not_found", `no document "${name}"`);
    // A tombstone means the doc is absent, so a create (base 0) on top of one is fine; the revision still continues from the tombstone.
    const createOverTombstone = !deleted && based === 0 && cur?.current.deleted === true;
    if (based !== rev && !createOverTombstone) throw new HubError("conflict", `stale write: ${name} is at revision ${rev}, the write was based on ${based}`, { revision: String(rev) });
    const next: WorkspaceDoc = { name, revision: rev + 1, updatedAt: new Date().toISOString(), updatedBy: actor, deleted, bytes: new TextEncoder().encode(text).length, text };
    const history = [...(cur?.history ?? []), next].slice(-INSTRUCTIONS_MAX_REVISIONS);
    await d.files.ensureDir(workspaceDocsDir(dataDir, ws));
    await d.files.writeAtomic(file, `${JSON.stringify({ name, current: next, history } satisfies DocFile, null, 2)}\n`);
    return next;
  });
}

export const putDoc = (dataDir: string, ws: string, name: string, text: string, based: number, actor: string, d: WorkspaceDocsDeps = realDeps()) => commit(d, dataDir, ws, name, based, actor, text, false);
/** Tombstone: the next revision is empty and `deleted`. Same stale-base rule as a put (409), so a stale client cannot resurrect or delete a newer doc. */
export const deleteDoc = (dataDir: string, ws: string, name: string, based: number, actor: string, d: WorkspaceDocsDeps = realDeps()) => commit(d, dataDir, ws, name, based, actor, "", true);

/**
 * Hub-held workspace instructions and standards (decision 0119): one JSON file per document under
 * `<dataDir>/workspaces/<ws>/docs/` (`instructions.json`, `standard.<name>.json`) holding `{name, current, history}`.
 * Each document has its own revision; a write carries the revision it was based on. Delete is a tombstone revision.
 */
import { join } from "node:path";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { INSTRUCTIONS_MAX_BYTES, INSTRUCTIONS_MAX_REVISIONS, InstructionsNameSchema, type WorkspaceDoc, type WorkspaceDocMeta } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { workspaceDocsDir } from "../../ports/layout.js";

/** The disk ports; tests may pass fakes. */
export interface WorkspaceDocsDeps {
  files: TextFilePort;
}
const realDeps = (): WorkspaceDocsDeps => ({ files: createTextFilePort() });

interface DocFile {
  name: string;
  current: WorkspaceDoc;
  history: WorkspaceDoc[];
}

/** One directory of revisioned documents. `check` throws on a name the scope refuses. */
export interface DocScope {
  dir: string;
  file(name: string): string;
  check(name: string): void;
  /** Says whose document it is, in warnings. */
  label: string;
  maxBytes: number;
}

const checkName = (name: string): void => {
  if (!InstructionsNameSchema.safeParse(name).success)
    throw new HubError("invalid_request", `document name "${name}" must be "instructions" or a lower-case standard name`);
};
const workspaceScope = (dataDir: string, ws: string): DocScope => {
  const dir = workspaceDocsDir(dataDir, ws);
  return {
    dir,
    file: (name) => join(dir, name === "instructions" ? "instructions.json" : `standard.${name}.json`),
    check: checkName,
    label: `workspace doc ${ws}`,
    maxBytes: INSTRUCTIONS_MAX_BYTES,
  };
};
const meta = ({ text: _t, ...m }: WorkspaceDoc): WorkspaceDocMeta => m;

const queues = new Map<string, Promise<unknown>>();
/** Serialise read-modify-write per file inside this process. */
function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

async function load(d: WorkspaceDocsDeps, s: DocScope, name: string): Promise<DocFile | undefined> {
  const text = await d.files.read(s.file(name));
  return text === undefined ? undefined : (JSON.parse(text) as DocFile);
}

/** The current document, tombstones included; undefined when never written. */
export async function getScopedDoc(s: DocScope, name: string, d: WorkspaceDocsDeps = realDeps()): Promise<WorkspaceDoc | undefined> {
  s.check(name);
  return (await load(d, s, name))?.current;
}

/** Newest first, at most 20 (the current one included). */
export async function listScopedRevisions(s: DocScope, name: string, d: WorkspaceDocsDeps = realDeps()): Promise<WorkspaceDoc[]> {
  s.check(name);
  const file = await load(d, s, name);
  if (!file) throw new HubError("not_found", `no document "${name}"`);
  return [...file.history].reverse();
}

/** Every live document of the scope, tombstones and unreadable files left out, in file name order. */
export async function listScopedDocs(s: DocScope, d: WorkspaceDocsDeps = realDeps()): Promise<WorkspaceDoc[]> {
  const files = (await d.files.listIfExists(s.dir)) ?? [];
  const out: WorkspaceDoc[] = [];
  for (const f of files.sort()) {
    if (!f.endsWith(".json")) continue;
    let doc: DocFile;
    try {
      const text = await d.files.read(join(s.dir, f));
      if (text === undefined) throw new Error("file vanished");
      doc = JSON.parse(text) as DocFile;
      if (!doc.current || typeof doc.name !== "string") throw new Error("not a document");
    } catch (e) {
      console.warn(`hubd: skipping unreadable ${s.label}/${f}: ${(e as Error).message}`);
      continue;
    }
    if (!doc.current.deleted) out.push({ ...doc.current, name: doc.name });
  }
  return out;
}

/** Write (or tombstone) the next revision; 409 when `based` is stale. */
export async function commitScopedDoc(
  s: DocScope,
  name: string,
  based: number,
  actor: string,
  text: string,
  deleted: boolean,
  d: WorkspaceDocsDeps = realDeps(),
): Promise<WorkspaceDoc> {
  s.check(name);
  if (new TextEncoder().encode(text).length > s.maxBytes) throw new HubError("invalid_request", `text is over ${s.maxBytes} bytes`);
  const file = s.file(name);
  return locked(file, async () => {
    const cur = await load(d, s, name);
    const rev = cur?.current.revision ?? 0;
    if (deleted && (!cur || cur.current.deleted)) throw new HubError("not_found", `no document "${name}"`);
    // A tombstone means the doc is absent, so a create (base 0) on top of one is fine; the revision still continues from the tombstone.
    const createOverTombstone = !deleted && based === 0 && cur?.current.deleted === true;
    if (based !== rev && !createOverTombstone)
      throw new HubError("conflict", `stale write: ${name} is at revision ${rev}, the write was based on ${based}`, { revision: String(rev) });
    const next: WorkspaceDoc = {
      name,
      revision: rev + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: actor,
      deleted,
      bytes: new TextEncoder().encode(text).length,
      text,
    };
    const history = [...(cur?.history ?? []), next].slice(-INSTRUCTIONS_MAX_REVISIONS);
    await d.files.ensureDir(s.dir);
    await d.files.writeAtomic(file, `${JSON.stringify({ name, current: next, history } satisfies DocFile, null, 2)}\n`);
    return next;
  });
}

export const getDoc = (dataDir: string, ws: string, name: string, d?: WorkspaceDocsDeps) => getScopedDoc(workspaceScope(dataDir, ws), name, d);
export const listDocRevisions = (dataDir: string, ws: string, name: string, d?: WorkspaceDocsDeps) => listScopedRevisions(workspaceScope(dataDir, ws), name, d);

/** The manifest: the instructions doc and every standard, tombstones left out. Text is included when `withText`. */
export async function listDocs(
  dataDir: string,
  ws: string,
  withText: boolean,
  d?: WorkspaceDocsDeps,
): Promise<{ instructions: (WorkspaceDocMeta & { text?: string }) | null; standards: (WorkspaceDocMeta & { text?: string })[] }> {
  let instructions: (WorkspaceDocMeta & { text?: string }) | null = null;
  const standards: (WorkspaceDocMeta & { text?: string })[] = [];
  for (const doc of await listScopedDocs(workspaceScope(dataDir, ws), d)) {
    const shaped = withText ? doc : meta(doc);
    if (doc.name === "instructions") instructions = shaped;
    else standards.push(shaped);
  }
  return { instructions, standards };
}

export const putDoc = (dataDir: string, ws: string, name: string, text: string, based: number, actor: string, d?: WorkspaceDocsDeps) =>
  commitScopedDoc(workspaceScope(dataDir, ws), name, based, actor, text, false, d);
/** Tombstone: the next revision is empty and `deleted`. Same stale-base rule as a put (409), so a stale client cannot resurrect or delete a newer doc. */
export const deleteDoc = (dataDir: string, ws: string, name: string, based: number, actor: string, d?: WorkspaceDocsDeps) =>
  commitScopedDoc(workspaceScope(dataDir, ws), name, based, actor, "", true, d);

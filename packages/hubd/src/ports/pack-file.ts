/** Read and write `<dataDir>/pack/pack.yaml`. Every read validates; every write is atomic and bumps the revision. */
import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import { PackFileSchema, PackWorkspaceSchema, isIanaTimeZone, type PackFile } from "@wolfpack/protocol";
import { parse, stringify } from "yaml";
import { HubError } from "../server/errors.js";
import { packFile } from "./layout.js";

const bad = (m: string) => new HubError("invalid_request", m);

/** Validate a parsed pack document; throws HubError naming the first problems. */
export function parsePack(doc: unknown, where = "pack.yaml"): PackFile {
  const r = PackFileSchema.safeParse(doc);
  if (!r.success)
    throw bad(
      `${where} invalid: ${r.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`,
    );
  return r.data;
}

function serializePack(pack: PackFile): string {
  return stringify(pack);
}

/** A workspace's KB metadata as the KB readers use it (graph labels and colours). */
export interface DeclaredWorkspace {
  label?: string;
  description?: string;
  color?: string;
}

/**
 * The KB's declared domains: `pack.yaml` `workspaces`, read from disk on every call (the registry writes it atomically, so a read never
 * sees a half-written pack). The one source for every hub-side "is this domain declared?" check: the KB commit and manage routes, the
 * curator's sweep gate, the KB graph and the offline `hubd kb-retire`. Only `workspaces` is read (the rest of the
 * pack is the registry's business). Missing or unreadable file: no domains (fail closed: every KB write is refused); an invalid entry declares nothing.
 */
export function declaredWorkspaces(dataDir: string): Record<string, DeclaredWorkspace> {
  let raw: unknown;
  try {
    raw = (parse(readFileSync(packFile(dataDir), "utf8")) as { workspaces?: unknown } | null)?.workspaces;
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, DeclaredWorkspace> = {};
  for (const [name, v] of Object.entries(raw)) {
    const r = PackWorkspaceSchema.safeParse(v ?? {});
    if (!r.success) continue; // an invalid entry declares nothing
    const w = r.data;
    out[name] = {
      ...(w.label ? { label: w.label } : {}),
      ...(w.description ? { description: w.description.trim() } : {}),
      ...(w.color ? { color: w.color.trim() } : {}),
    };
  }
  return out;
}

/**
 * The owner's time zone for loop schedules: `pack.yaml` `timezone`, read on every call. Missing, unreadable or invalid: the hub host zone
 * (Intl), logged once.
 */
export function packTimezone(dataDir: string, log: (m: string) => void = (m) => console.log(m), warned: { done: boolean } = { done: false }): string {
  let tz: unknown;
  try {
    tz = (parse(readFileSync(packFile(dataDir), "utf8")) as { timezone?: unknown } | null)?.timezone;
  } catch {
    tz = undefined;
  }
  if (typeof tz === "string" && isIanaTimeZone(tz)) return tz;
  const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!warned.done) {
    warned.done = true;
    log(`hubd: pack.yaml has no valid timezone; loop schedules use the host zone ${host}`);
  }
  return host;
}

/** The pack, or undefined when no pack file exists yet. Throws HubError when the file is unreadable or invalid. */
export async function readPack(dataDir: string): Promise<PackFile | undefined> {
  let text: string;
  try {
    text = await readFile(packFile(dataDir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    throw bad(`pack.yaml is not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  return parsePack(migrateLegacyReads(doc));
}

/**
 * A pack.yaml written before F6-2 has `reads: [workspace, ...]` per wolf. It is read as `contributor` roles, which is what `reads` effectively
 * granted before (decision 0027), and one warning per migrated wolf names the role it got. An explicit role for the same workspace wins, and the
 * key is gone at the next write. Only a file read does this; the API refuses `reads`.
 */
function migrateLegacyReads(doc: unknown): unknown {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return doc;
  const wolves = (doc as { wolves?: unknown }).wolves;
  if (typeof wolves !== "object" || wolves === null) return doc;
  const out: Record<string, unknown> = {};
  for (const [name, w] of Object.entries(wolves)) {
    if (typeof w !== "object" || w === null || !("reads" in w)) {
      out[name] = w;
      continue;
    }
    const { reads, ...rest } = w as { reads: unknown; roles?: Record<string, unknown> };
    const listed = Array.isArray(reads) ? reads.filter((r): r is string => typeof r === "string") : [];
    if (listed.length)
      console.warn(
        `hubd: pack.yaml wolf ${JSON.stringify(name)} still has legacy \`reads\`; migrated ${listed.length} workspace(s) to the contributor role (what reads granted before). Edit pack.yaml roles to change it.`,
      );
    out[name] = { ...rest, ...(listed.length || rest.roles ? { roles: { ...Object.fromEntries(listed.map((r) => [r, "contributor"])), ...rest.roles } } : {}) };
  }
  return { ...(doc as object), wolves: out };
}

/**
 * Validate and write the pack atomically with revision = the stored revision + 1 (the first revision is 1, as the importer writes).
 * With `expectRevision` (0 = no pack yet) a mismatch throws a `conflict` HubError and writes nothing. Returns what was written.
 */
export async function writePack(dataDir: string, next: PackFile, opts: { expectRevision?: number } = {}): Promise<PackFile> {
  const current = await readPack(dataDir);
  if (opts.expectRevision !== undefined && opts.expectRevision !== (current?.revision ?? 0)) {
    throw new HubError("conflict", `pack revision is ${current?.revision ?? 0}, expected ${opts.expectRevision}`);
  }
  const pack = parsePack({ ...next, revision: (current?.revision ?? 0) + 1 });
  await mkdir(dirname(packFile(dataDir)), { recursive: true });
  await writeFileAtomic(packFile(dataDir), serializePack(pack));
  return pack;
}

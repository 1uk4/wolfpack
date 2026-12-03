/** Read and write `<dataDir>/pack/pack.yaml`. Every read validates; every write is atomic and bumps the revision. */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import { PackFileSchema, type PackFile } from "@wolfpack/protocol";
import { parse, stringify } from "yaml";
import { HubError } from "./errors.js";
import { packFile } from "./layout.js";

const bad = (m: string) => new HubError("invalid_request", m);

/** Validate a parsed pack document; throws HubError naming the first problems. */
export function parsePack(doc: unknown, where = "pack.yaml"): PackFile {
  const r = PackFileSchema.safeParse(doc);
  if (!r.success) throw bad(`${where} invalid: ${r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export function serializePack(pack: PackFile): string {
  return stringify(pack);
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
  return parsePack(doc);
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

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { gitOk } from "./git.js";

export const MANIFEST_PATH = ".wolfpack/workspace.yaml";

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "env entries are variable names only (no values)");

const setupStep = z.object({
  run: z.array(z.string().min(1)).min(1, "run is an argv array"),
  timeoutSec: z.number().positive().default(600),
  name: z.string().min(1).optional(),
}).strict();

export const WorkspaceManifestSchema = z.object({
  name: z.string().min(1),
  origin: z.string().min(1),
  base: z.string().min(1),
  setup: z.array(setupStep).default([]),
  env: z.array(envName).default([]),
  hints: z.object({
    testDirs: z.array(z.string()).optional(),
    ignore: z.array(z.string()).optional(),
  }).strict().optional(),
}).strict();

export type WorkspaceManifest = z.infer<typeof WorkspaceManifestSchema>;

/** Parse and validate manifest text. Throws an Error with a readable message. */
export function parseManifest(text: string): WorkspaceManifest {
  let raw: unknown;
  try { raw = parse(text); } catch (e) { throw new Error(`workspace manifest is not valid YAML: ${e instanceof Error ? e.message : String(e)}`); }
  const r = WorkspaceManifestSchema.safeParse(raw);
  if (!r.success) throw new Error(`invalid workspace manifest: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export function loadManifest(repoRoot: string): WorkspaceManifest {
  return parseManifest(readFileSync(join(repoRoot, MANIFEST_PATH), "utf8"));
}

/** "<repo-relative path>@<HEAD sha>" */
export async function manifestRef(repoRoot: string): Promise<string> {
  return `${MANIFEST_PATH}@${await gitOk(repoRoot, ["rev-parse", "HEAD"])}`;
}

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { gitOk } from "./git.js";

export const MANIFEST_PATH = ".wolfpack/workspace.yaml";

const RESERVED_ENV = /^(?:PATH|HOME|LANG|LC_.*|TMPDIR|USER|SHELL|TERM|CI|NODE_OPTIONS|LD_.*|DYLD_.*|npm_config_.*|GIT_.*)$/i;
const envName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "env entries are variable names only (no values)")
  .refine(
    (n) => !RESERVED_ENV.test(n),
    "env name is reserved (PATH, HOME, LANG, LC_*, TMPDIR, USER, SHELL, TERM, CI, NODE_OPTIONS, LD_*, DYLD_*, npm_config_*, GIT_*)",
  );

/** A branch name that cannot be read as a git option and has no traversal. */
export function isValidBase(b: string): boolean {
  return /^[A-Za-z0-9_][\w./-]*$/.test(b) && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock");
}

const setupStep = z
  .object({
    run: z.array(z.string().min(1)).min(1, "run is an argv array"),
    timeoutSec: z.number().positive().max(3600).default(600),
    name: z.string().min(1).optional(),
  })
  .strict();

export const WorkspaceManifestSchema = z
  .object({
    name: z
      .string()
      .regex(/^[\w.-]+$/, "name may contain letters, digits, _ . - only")
      .refine((n) => n !== "." && n !== "..", "name cannot be . or .."),
    origin: z.string().min(1),
    base: z.string().refine(isValidBase, "base must be a plain branch name (no leading '-', no '..')"),
    setup: z.array(setupStep).max(50).default([]),
    env: z.array(envName).default([]),
    hints: z
      .object({
        testDirs: z.array(z.string()).optional(),
        ignore: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type WorkspaceManifest = z.infer<typeof WorkspaceManifestSchema>;

/** Parse and validate manifest text. Throws an Error with a readable message. */
export function parseManifest(text: string): WorkspaceManifest {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new Error(`workspace manifest is not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
  }
  const r = WorkspaceManifestSchema.safeParse(raw);
  if (!r.success) throw new Error(`invalid workspace manifest: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

const execFileP = promisify(execFile);

/** Reads the manifest committed at `ref` (default HEAD; pass the sha from manifestRef so both agree; so it agrees with manifestRef). Only a non-git dir falls back to the working tree. 10 s git timeout. */
export async function loadManifest(repoRoot: string, ref = "HEAD"): Promise<WorkspaceManifest> {
  const opts = { cwd: repoRoot, encoding: "utf8" as const, timeout: 10_000 };
  let isGit = true;
  try {
    await execFileP("git", ["rev-parse", "--git-dir"], opts);
  } catch {
    isGit = false;
  }
  if (!isGit) return parseManifest(readFileSync(join(repoRoot, MANIFEST_PATH), "utf8"));
  const { stdout } = await execFileP("git", ["show", `${ref}:${MANIFEST_PATH}`], opts);
  return parseManifest(stdout);
}

/** "<repo-relative path>@<HEAD sha>" */
export async function manifestRef(repoRoot: string): Promise<string> {
  return `${MANIFEST_PATH}@${await gitOk(repoRoot, ["rev-parse", "HEAD"])}`;
}

/** Stable sha256 of what a manifest can make a machine run: origin, base, setup and env names (name and hints excluded). For a trust gate. */
export function manifestDigest(m: WorkspaceManifest): string {
  const canon = {
    origin: m.origin,
    base: m.base,
    setup: m.setup.map((s) => ({ run: s.run, timeoutSec: s.timeoutSec, name: s.name ?? null })),
    env: [...m.env].sort(),
  };
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex");
}

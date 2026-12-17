import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ReportedInstance } from "@wolfpack/protocol";

const run = promisify(execFile);
const MANIFEST = ".wolfpack/workspace.yaml";

/** `<.wolfpack/workspace.yaml>@<HEAD sha>` when the root has a manifest; undefined when it has none or git cannot answer (never throws). */
export async function manifestRefOf(root: string): Promise<string | undefined> {
  if (!existsSync(join(root, MANIFEST))) return undefined;
  try {
    const { stdout } = await run("git", ["rev-parse", "HEAD"], { cwd: root, timeout: 5000 });
    const sha = stdout.trim();
    return /^[0-9a-f]{7,64}$/.test(sha) ? `${MANIFEST}@${sha}` : undefined;
  } catch {
    return undefined;
  }
}

/** The workspace checkouts this machine reports: one row per wolf and per workspace it is subscribed to, at the wolf's workspace root. */
export async function instancesOf(wolves: { identity: { name: string; domains: string[] }; capability: { workspace: string } }[]): Promise<ReportedInstance[]> {
  const out: ReportedInstance[] = [];
  for (const w of wolves) {
    const root = w.capability.workspace;
    const manifestRef = await manifestRefOf(root);
    for (const workspace of w.identity.domains) out.push({ workspace, wolf: w.identity.name, path: root, ...(manifestRef ? { manifestRef } : {}) });
  }
  return out;
}

/**
 * <run dir>/proof.json: what `ci flake prove` saw, tied to the proven content by its tree hash.
 * The digest catches a hand edit or a half-written file, not forgery.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Delay } from "./delay.js";
import type { LoadPlan } from "./load.js";
import type { Mode } from "./repro.js";

export interface Proof {
  version: 1;
  id: string;
  at: string;
  baseSha: string;
  tree: string;
  platform: string;
  cpus: number;
  condition: { mode: Mode; load?: LoadPlan | undefined; delay?: Delay | undefined; alone?: boolean | undefined };
  before: { startedAt: string; runs: number; failures: number };
  required: number;
  after: { runs: number; medianMs: number };
  changed: string[];
  unchecked: string[];
  /** One line each; `finish` accepts them only listed in a draft PR. */
  flags?: string[] | undefined;
  timeoutEvidence?: string | undefined;
  /** sha256 of the JSON of all other fields. */
  digest: string;
}

/** A Markdown block to paste into the PR description; tildes, so that backticks in a flag cannot close it. */
export const flagBlock = (flags: string[]): string => ["### Flake proof flags", "", "~~~~text", ...flags, "~~~~"].join("\n");

const file = (dir: string): string => join(dir, "proof.json");
const digest = (proof: Omit<Proof, "digest">): string => createHash("sha256").update(JSON.stringify(proof)).digest("hex");

export function writeProof(dir: string, proof: Omit<Proof, "digest">): void {
  writeFileSync(`${file(dir)}.tmp`, `${JSON.stringify({ ...proof, digest: digest(proof) }, null, 2)}\n`);
  renameSync(`${file(dir)}.tmp`, file(dir));
}

/** Undefined when missing, unreadable or changed since it was written. */
export function readProof(dir: string): Proof | undefined {
  try {
    const found = JSON.parse(readFileSync(file(dir), "utf8")) as Proof;
    const { digest: claimed, ...rest } = found;
    return claimed === digest(rest) ? found : undefined;
  } catch {
    return undefined;
  }
}

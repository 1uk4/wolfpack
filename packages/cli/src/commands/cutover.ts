import { CliError } from "../cli/errors.js";
import type { Flags } from "../cli/table.js";

/** `wolfpack cutover <verb>`: a thin wrapper over `hubd cutover <verb>` (the library lives in @wolfpack/hubd; ADR 0075). */
export async function cutoverVerb(verb: "snapshot" | "plan" | "apply" | "verify", flags: Flags): Promise<void> {
  const argv = ["cutover", verb];
  for (const k of ["hub-data", "backup-dir", "hub-host", "hub-port", "ledger-fresh-seconds"]) {
    const v = flags[k];
    if (typeof v === "string") argv.push(`--${k}`, v);
  }
  if (flags["no-port-check"] === true) argv.push("--no-port-check");
  const { main } = await import("@wolfpack/hubd/cli");
  try {
    await main(argv, process.env, (m) => console.log(m));
  } catch (e) {
    throw new CliError("failed", e instanceof Error ? e.message : String(e));
  }
}

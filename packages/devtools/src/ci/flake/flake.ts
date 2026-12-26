/**
 * ci flake scan [--since <days>] [--json] [--log <file>]
 * ci flake next [--json] [--log <file>] [--base <ref>]
 * Read-only on GitHub and git; the only thing written is the flake log. No model calls.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { formatDossier } from "./dossier.js";
import { nextFlake } from "./next.js";
import type { FlakePort } from "./port.js";
import { scanRuns } from "./scan.js";

const USAGE = "Usage: ci flake scan [--since <days>] [--json] [--log <file>] | ci flake next [--json] [--log <file>] [--base <ref>]";

/** The remote-tracking ref of the current branch's upstream: the local branch can lag behind it. */
export function upstream(port: FlakePort): string {
  let ref = "";
  try {
    ref = port.git(["rev-parse", "--symbolic-full-name", "@{upstream}"]).trim();
  } catch {
    // no upstream
  }
  return ref.startsWith("refs/remotes/") ? ref.slice("refs/remotes/".length) : "HEAD";
}

export function runFlake(argv: string[], port: FlakePort): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      since: { type: "string", default: "14" },
      json: { type: "boolean", default: false },
      log: { type: "string", default: join(homedir(), ".wolfpack", "flakes", "log.jsonl") },
      base: { type: "string" },
    },
  });
  const [command, ...extra] = positionals;
  const since = Number(values.since);
  const usage = new CliError("usage", USAGE, { exitCode: 2 });
  if (extra.length || !(since > 0) || values.base?.startsWith("-")) throw usage;

  if (command === "scan") {
    const { runs, added } = scanRuns(port, { since, log: values.log });
    if (values.json) port.print(JSON.stringify({ runs, added: added.length, sightings: added }));
    else port.print(`Scanned ${runs} re-run CI runs: ${added.length} new sightings in ${values.log}`);
  } else if (command === "next") {
    const base = values.base ?? upstream(port);
    const test = nextFlake(port, { log: values.log, base });
    if (values.json) port.print(JSON.stringify({ base, test: test ?? null }));
    else port.print(`base: ${base}\n${test ? formatDossier(test) : "No flaky test to fix."}`);
  } else throw usage;
}

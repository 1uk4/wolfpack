import { verifyCutover } from "./verify.js";
import { runCutover } from "./run.js";
import { snapshotHub } from "./snapshot.js";

export const CUTOVER_USAGE = `hubd cutover snapshot|plan|apply|verify --hub-data <dir> --backup-dir <dir> [--hub-host <h>] [--hub-port <n>] [--ledger-fresh-seconds <n>] [--workerd-data <dir>]... [--boot-check] [--old-console-data <dir>]
  snapshot  tar the hub data dir into the backup dir with a sha256 manifest
  plan      what apply would do (writes nothing)
  apply     preflight (verified backup, source stopped), then the steps in order; a second run is a no-op
  verify    re-hash the backup`;

/** Parse and run `cutover <verb> ...flags`. Nothing here deletes. */
export async function cutoverMain(argv: string[], log: (m: string) => void = console.log): Promise<void> {
  const [verb, ...rest] = argv;
  if (verb !== "snapshot" && verb !== "plan" && verb !== "apply" && verb !== "verify") throw new Error(CUTOVER_USAGE);
  const f: Record<string, string> = {};
  const workerdData: string[] = [];
  const bootCheck = rest.includes("--boot-check");
  const args = rest.filter((a) => a !== "--boot-check");
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i]!;
    const v = args[i + 1];
    if (!k.startsWith("--") || v === undefined || v.startsWith("--")) throw new Error(`${k} needs a value\n${CUTOVER_USAGE}`);
    if (k === "--workerd-data") workerdData.push(v);
    else f[k.slice(2)] = v;
  }
  const hubData = f["hub-data"];
  const backupDir = f["backup-dir"];
  if (!hubData || !backupDir) throw new Error(`cutover ${verb} requires --hub-data and --backup-dir`);
  if (verb === "snapshot") {
    const m = await snapshotHub({ hubData, backupDir });
    log(`snapshot: ${m.files.length} files, ${m.bytes} bytes, sha256 ${m.sha256}`);
    return;
  }
  if (verb === "verify") {
    const p = await verifyCutover({ hubData, backupDir, bootCheck });
    if (p.length) throw new Error(`verify failed: ${p.join("; ")}`);
    log("verify: snapshot intact, pack.yaml loads, counts and epoch consistent");
    return;
  }
  await runCutover({
    mode: verb,
    hubData,
    backupDir,
    hubHost: f["hub-host"],
    hubPort: f["hub-port"] ? Number(f["hub-port"]) : undefined,
    ledgerFreshMs: f["ledger-fresh-seconds"] ? Number(f["ledger-fresh-seconds"]) * 1000 : undefined,
    workerdData,
    oldConsoleData: f["old-console-data"],
    log,
  });
}

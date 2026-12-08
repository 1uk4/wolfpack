import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPack } from "../pack-file.js";
import { STATE_NAME } from "./run.js";
import { countHub, verifySnapshot } from "./snapshot.js";

const freePort = () => new Promise<number>((ok, fail) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); s.on("error", fail); });

/** Start the built hubd on a copy of the data dir; expect /healthz 200 and GET / not 5xx other than 503. */
export async function bootCheck(hubData: string): Promise<string[]> {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  if (!existsSync(cli)) return ["boot-check: the hubd build (dist/cli.js) is not available"];
  const tmp = mkdtempSync(join(tmpdir(), "cutover-boot-"));
  const copy = join(tmp, "data");
  cpSync(hubData, copy, { recursive: true });
  const port = await freePort();
  const child = spawn(process.execPath, [cli, "serve", "--data-dir", copy, "--port", String(port), "--host", "127.0.0.1"], { stdio: "ignore" });
  const problems: string[] = [];
  try {
    let health = 0;
    for (let i = 0; i < 100 && health !== 200; i++) {
      await new Promise((r) => setTimeout(r, 100));
      health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status, () => 0);
    }
    if (health !== 200) problems.push(`boot-check: /healthz answered ${health || "nothing"}`);
    else {
      const root = (await fetch(`http://127.0.0.1:${port}/`)).status;
      if (root >= 500 && root !== 503) problems.push(`boot-check: GET / answered ${root}`);
    }
  } finally {
    child.kill("SIGTERM");
    rmSync(tmp, { recursive: true, force: true });
  }
  return problems;
}

/** The post-apply checks. Returns the problems (empty = ok). */
export async function verifyCutover(o: { hubData: string; backupDir: string; bootCheck?: boolean }): Promise<string[]> {
  const v = await verifySnapshot(o.backupDir);
  if (!v.ok) return [`snapshot: ${v.problems.join("; ")}`];
  const problems: string[] = [];
  try {
    if (!(await readPack(o.hubData))) problems.push("pack.yaml is missing");
  } catch (e) {
    problems.push(`pack.yaml does not load: ${(e as Error).message}`);
  }
  const before = v.manifest!.counts;
  const after = countHub(o.hubData);
  if (!before) problems.push("manifest has no recorded counts (snapshot predates verify)");
  else {
    if (after.ledger < before.work) problems.push(`work items: ${after.ledger} in the ledger after apply, ${before.work} legacy files before`);
    if (after.kb < before.kb) problems.push(`KB entries: ${after.kb} after apply, ${before.kb} before`);
    const sf = join(o.backupDir, STATE_NAME);
    const ran = existsSync(sf) && Boolean((JSON.parse(readFileSync(sf, "utf8")) as { steps: Record<string, unknown> }).steps["work-import"]);
    if (ran && (after.epoch === null || after.epoch === before.epoch)) problems.push("work ETag epoch did not change after work-import");
  }
  if (o.bootCheck) problems.push(...(await bootCheck(o.hubData)));
  return problems;
}

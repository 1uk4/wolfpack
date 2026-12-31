/** `hubd work-server` against the compiled CLI: the spawn contract wolfd and workerd rely on. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../dist/cli/cli.js", import.meta.url));
const dirs: string[] = [];
const kids: ChildProcess[] = [];

function start(dir: string) {
  const child = spawn(process.execPath, [cli, "work-server", "--ledger-dir", dir], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH } });
  kids.push(child);
  const exited = new Promise<number | null>((r) => child.once("exit", (c) => r(c)));
  const line = new Promise<Record<string, any>>((ok, bad) => {
    let buf = "";
    const t = setTimeout(() => bad(new Error("no stdout line")), 25_000);
    child.stdout!.on("data", (d: Buffer) => {
      buf += String(d);
      const i = buf.indexOf("\n");
      if (i >= 0) {
        clearTimeout(t);
        ok(JSON.parse(buf.slice(0, i)));
      }
    });
  });
  return { child, line, exited };
}

afterEach(() => {
  for (const k of kids.splice(0)) if (k.exitCode === null) k.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("hubd work-server", () => {
  it("serves an authenticated /v1/work, refuses a second server on the ledger, exits 0 on SIGTERM", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-ws-"));
    dirs.push(dir);
    const a = start(dir);
    const info = await a.line;
    expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const ok = await fetch(`${info.url}/v1/work/requests`, { headers: { authorization: `Bearer ${info.token}` } });
    expect(ok.status).toBe(200);
    expect((await fetch(`${info.url}/v1/work/requests`)).status).toBe(401);

    const b = start(dir);
    const err = await b.line;
    expect(err.error.code).toBe("ledger_held");
    expect(await b.exited).toBe(1);

    a.child.kill("SIGTERM");
    expect(await a.exited).toBe(0);
  }, 60_000);

  it("exits 0 on a SIGTERM sent the moment its ready line is written", async () => {
    const preload = `const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const sent = write(chunk, ...rest);
  if (String(chunk).includes('"url"')) process.kill(process.pid, "SIGTERM");
  return sent;
};`;
    const dir = mkdtempSync(join(tmpdir(), "ws-stop-"));
    dirs.push(dir);
    const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "work-server", "--ledger-dir", dir], {
      stdio: ["pipe", "ignore", "ignore"],
      env: { PATH: process.env.PATH },
    });
    kids.push(child);
    expect(await new Promise((r) => child.once("exit", r))).toBe(0);
  });

  it("exits when stdin closes (the parent died)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-ws-"));
    dirs.push(dir);
    const a = start(dir);
    await a.line;
    a.child.stdin!.end();
    expect(await a.exited).toBe(0);
  }, 60_000);
});

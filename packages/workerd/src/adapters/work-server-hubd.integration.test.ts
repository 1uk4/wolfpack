/** The REAL hubd `work-server` entry (packages/hubd/dist/cli/cli.js) on a snapshot dir. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { sandboxPaths, takeSnapshot } from "@wolfpack/engine";
import { startWorkServerProcess } from "./work-server-process.js";

const entry = join(dirname(fileURLToPath(import.meta.url)), "../../../hubd/dist/cli/cli.js");
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function snapshot(): string {
  const root = mkdtempSync(join(tmpdir(), "workerd-hubd-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, "src");
  mkdirSync(join(src, "work/ledger"), { recursive: true });
  writeFileSync(join(src, "work/ledger/work-events.jsonl"), "");
  mkdirSync(join(src, "den"), { recursive: true });
  const sandbox = join(root, "sandbox");
  takeSnapshot({ source: { workDir: join(src, "work"), denDir: join(src, "den") }, devRoot: sandbox, denName: "a" });
  return sandbox;
}

describe.skipIf(!existsSync(entry))("hubd work-server child", () => {
  it("starts with a url and token, answers /healthz, releases the lock when stdin closes, and refuses a second start while held", async () => {
    const sandbox = snapshot();
    const h = await startWorkServerProcess(sandbox, { entry });
    cleanup.push(() => h.close());
    expect(h.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(h.token.length).toBeGreaterThan(10);
    expect((await fetch(`${h.url}/healthz`)).ok).toBe(true);
    expect(existsSync(sandboxPaths(sandbox).workServerFile)).toBe(true);

    await expect(startWorkServerProcess(sandbox, { entry })).rejects.toThrow(/ledger_held/);

    await h.close();
    expect(existsSync(sandboxPaths(sandbox).workServerLock)).toBe(false);
    expect(existsSync(sandboxPaths(sandbox).workServerFile)).toBe(false);
    const again = await startWorkServerProcess(sandbox, { entry });
    await again.close();
  });
});

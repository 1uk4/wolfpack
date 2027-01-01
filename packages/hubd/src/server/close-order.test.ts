import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sandboxPaths } from "@wolfpack/engine";
import { createHubServer } from "../server.js";
import { kbLockFile } from "../services/kb/kb-commits.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

it("closes the hub parts in the pinned order: curator drain starts first, sync stops follow, writers drain once the curator is done", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-close-"));
  tmp.push(dataDir);
  const steps: string[] = [];
  const hub = await createHubServer({ dataDir, __onCloseStep: (n) => steps.push(n) });
  await hub.close();
  expect(steps).toEqual([
    "health",
    "revisions",
    "curator",
    "watcher",
    "tokens",
    "bus",
    "linkContrib",
    "commandHub",
    "link",
    "server",
    "writer",
    "kbWriter",
    "pendingPromotes",
    "messageDelivery",
    "kbUsage",
  ]);
});

it("settles close() with an error, having run the later closes, when a writer fails to close", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-close-"));
  tmp.push(dataDir);
  const steps: string[] = [];
  const hub = await createHubServer({ dataDir, __onCloseStep: (n) => steps.push(n) });
  const { runDir } = sandboxPaths(dataDir);
  chmodSync(runDir, 0o500);
  try {
    await expect(hub.close()).rejects.toThrow(/writer/);
    expect(steps).toContain("kbUsage");
  } finally {
    chmodSync(runDir, 0o700);
  }
});

it.each(["health", "bus"])("closes both writers before close() rejects when the %s step throws", async (part) => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-close-"));
  tmp.push(dataDir);
  const hub = await createHubServer({
    dataDir,
    __onCloseStep: (n) => {
      if (n === part) throw new Error("boom");
    },
  });
  const failure = await hub.close().then(
    () => "resolved",
    (e: Error) => e.message,
  );
  expect(existsSync(sandboxPaths(dataDir).workServerLock)).toBe(false);
  expect(existsSync(kbLockFile(dataDir))).toBe(false);
  expect(failure).toBe(`hub close failed: ${part}`);
});

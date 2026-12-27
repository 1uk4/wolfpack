import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createHubServer } from "../server.js";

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

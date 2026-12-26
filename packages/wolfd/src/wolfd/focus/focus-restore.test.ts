/** Upgrade path: a feature thread saved before focus files existed gets its feature as focus when wolfd starts; a closed one gets none. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFocus } from "@wolfpack/memory";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { saveThread } from "../threads/threads.js";

let den: string | undefined;
let server: WolfServer | undefined;
afterEach(async () => {
  await server?.close();
  if (den) rmSync(den, { recursive: true, force: true });
  den = server = undefined;
});

describe("restoring saved feature threads", () => {
  it("focuses an open saved feature thread that has no focus file, and leaves a closed one without", async () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-restore-"));
    saveThread(den, { id: "alpha/feature-work-acme-f0000001", conversationId: "101", kind: "feature", workItemId: "work-acme-f0000001", title: "Open" });
    saveThread(den, {
      id: "alpha/feature-work-acme-f0000002",
      conversationId: "102",
      kind: "feature",
      workItemId: "work-acme-f0000002",
      title: "Done",
      closedReason: "Closed by you",
    });
    const engines = new Map([
      ["101", new ScriptedEngine({ delayMs: 1, id: "101" })],
      ["102", new ScriptedEngine({ delayMs: 1, id: "102" })],
    ]);
    server = new WolfServer({
      name: "alpha",
      den,
      conversation: new ScriptedEngine({ delayMs: 1, id: "900" }),
      conversations: { create: async () => new ScriptedEngine({ delayMs: 1, id: "999" }), get: async (id: string) => engines.get(id) },
    });
    await server.attach();
    expect(readFocus(den, "alpha/feature-work-acme-f0000001")).toMatchObject({
      workspace: "acme",
      itemId: "work-acme-f0000001",
      featureId: "work-acme-f0000001",
    });
    expect(readFocus(den, "alpha/feature-work-acme-f0000002")).toBeNull();
  });
});

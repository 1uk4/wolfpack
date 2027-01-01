import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenStore } from "./den-store.js";
import { createToolAskLedger } from "./tool-ask-ledger.js";
import { testFolder } from "./__fixtures__/folder.js";

let den = "";
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "kept-"));
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

describe("a folder that could leave this computer", () => {
  it("gets no key pair, key record or ask ledger written", async () => {
    const folder = {
      ...testFolder(den),
      assertKeptHere: () => {
        throw new Error("not kept here");
      },
    };
    const store = createDenStore(folder);
    store.open(expect.unreachable);
    const seal = { generateMachineKeyPair: async () => ({ publicKey: "p", privateKeyPkcs8: new Uint8Array([1]) }) };
    const record = { id: "cn-a", changeId: "ch-1", url: "https://service.example/mcp", keyHeader: "Authorization", key: "example-key" };

    await expect.soft(store.keyPair(seal as never)).rejects.toThrow("not kept here");
    expect.soft(() => store.save(record, expect.unreachable)).toThrow("not kept here");
    expect.soft(() => createToolAskLedger(folder).forget("d", undefined)).toThrow("not kept here");
    for (const name of ["keypair.json", "cn-a.json", "tool-asks.json"]) expect.soft(existsSync(join(folder.path, name)), name).toBe(false);
  });
});

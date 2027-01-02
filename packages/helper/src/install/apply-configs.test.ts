import type * as Fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import { FakeMachine, hubKey, script, SOURCE } from "./__fixtures__/fake-sys.js";
import { install } from "./commands.js";

const written = vi.hoisted(() => new Map<string, Buffer>());

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const rootOwned = (path: string) => ({
    uid: 0,
    mode: 0o640,
    size: written.get(path)?.length ?? 0,
    isFile: () => written.has(path),
    isDirectory: () => !written.has(path),
  });
  return {
    ...fs,
    lstatSync: (path: string) => (path.startsWith("/etc/wolfpack-") ? rootOwned(path) : fs.lstatSync(path)),
    readFileSync: (path: string, encoding?: BufferEncoding) => (written.has(path) ? written.get(path)!.toString() : fs.readFileSync(path, encoding)),
  };
});

describe("the config an install writes", () => {
  it("is accepted by the helper's own loader", async () => {
    const key = hubKey();
    const sys = new FakeMachine();
    sys.addWolf("wolf-ada", 1001);
    sys.put("/root/hub.pem", { data: Buffer.from(key.pem) });
    const talk = script({
      checksum: sys.release("one"),
      "server or user": "server",
      "name for this computer": "box",
      "users your agents": "wolf-ada",
      "public key file": "/root/hub.pem",
      fingerprint: key.fingerprint,
      "test the connection": "example.test:443",
      "Type yes": "yes",
    });
    await install(sys, talk, SOURCE);
    const helper = "/etc/wolfpack-helper/config.json";
    written.set(helper, sys.read(helper));
    expect(loadConfig(helper, 0).wolves).toEqual([{ user: "wolf-ada", wolfIds: ["ada"] }]);
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readJoinedHub, readLocalMachine } from "./local-machine.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const dirWith = (hub?: string) => {
  const d = mkdtempSync(join(tmpdir(), "local-machine-"));
  dirs.push(d);
  if (hub !== undefined) writeFileSync(join(d, "hub.json"), hub);
  return d;
};

describe("readLocalMachine", () => {
  it("returns the hostId of a paired machine, undefined when not paired, and warns on a broken hub.json", async () => {
    expect(await readLocalMachine(dirWith('{"hostId":"ranger"}'))).toBe("ranger");
    expect(await readLocalMachine(dirWith())).toBeUndefined();
    const warned: string[] = [];
    expect(await readLocalMachine(dirWith("{nope"), (m) => warned.push(m))).toBeUndefined();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("hub.json");
  });
});

describe("readJoinedHub", () => {
  it("is undefined for a missing file, malformed JSON, or a non-string hubUrl", async () => {
    expect(await readJoinedHub(dirWith())).toBeUndefined();
    expect(await readJoinedHub(dirWith("{nope"))).toBeUndefined();
    expect(await readJoinedHub(dirWith('{"hubUrl":42,"token":"t"}'))).toBeUndefined();
  });
  it("returns the hub without a token when the token is empty", async () => {
    expect(await readJoinedHub(dirWith('{"hubUrl":"https://h.test","token":"","hostId":"ranger"}'))).toEqual({ hubUrl: "https://h.test", hostId: "ranger" });
  });
  it("returns hub, token and host for a full file", async () => {
    expect(await readJoinedHub(dirWith('{"hubUrl":"https://h.test","token":"t","hostId":"ranger"}'))).toEqual({
      hubUrl: "https://h.test",
      token: "t",
      hostId: "ranger",
    });
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLocalMachine } from "./local-machine.js";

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

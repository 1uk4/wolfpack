/** machine-keys.json on disk: exact bytes, owner-only mode, no temp file left, and a hand-written file loads (work-wolfpack-Xh0dUUm). */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMachineKeys } from "./machine-keys.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-mkfile-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const PK = "A".repeat(43);

describe("machine keys file", () => {
  it("writes the compact JSON bytes with mode 0600 and leaves no temp file", async () => {
    const mk = createMachineKeys(dir);
    await mk.observe("h1", PK);
    const raw = readFileSync(join(dir, "machine-keys.json"), "utf8");
    expect(raw).toBe(`{"h1":{"pubkey":"${PK}","fingerprint":"66687aadf862bd77","changed":false}}`);
    expect(statSync(join(dir, "machine-keys.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["machine-keys.json"]);
  });

  it("loads a hand-written file, and starts empty when it is unreadable", () => {
    writeFileSync(join(dir, "machine-keys.json"), '{"h2":{"pubkey":"pk","fingerprint":"fp","changed":true}}');
    expect(createMachineKeys(dir).get("h2")).toEqual({ pubkey: "pk", fingerprint: "fp", changed: true });
    writeFileSync(join(dir, "machine-keys.json"), "{nope");
    expect(createMachineKeys(dir).all()).toEqual({});
  });
});

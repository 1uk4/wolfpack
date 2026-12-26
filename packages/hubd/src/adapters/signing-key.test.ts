import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOrCreateSigningKey, signingKeyFile } from "./signing-key.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-signkey-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("hub signing key file", () => {
  it("is created once, 0600 in a 0700 directory, and a restart reads the same key", () => {
    const first = loadOrCreateSigningKey(dir);
    expect(first.kid).toMatch(/^[0-9a-f]{16}$/);
    expect(statSync(signingKeyFile(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "auth")).mode & 0o777).toBe(0o700);
    expect(loadOrCreateSigningKey(dir)).toEqual(first);
  });

  it("two creators racing end with the same key", async () => {
    const [a, b] = await Promise.all([0, 1].map(async () => loadOrCreateSigningKey(dir)));
    expect(a).toEqual(b);
    expect(loadOrCreateSigningKey(dir)).toEqual(a);
  });
});

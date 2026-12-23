import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isUseOn, useOffMessage } from "./providers.js";
import { readKeyUses, writeKeyUses } from "./key-uses.js";

describe("key uses", () => {
  it("round-trips ticks at 0600, and only an explicit false is off", () => {
    const f = join(mkdtempSync(join(tmpdir(), "uses-")), "sub", "keys.uses.json");
    expect(readKeyUses(f)).toEqual({});
    writeKeyUses(f, { anthropic: { chat: false, memory: true }, bogus: { chat: false } });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const u = readKeyUses(f);
    expect(u).toEqual({ anthropic: { chat: false, memory: true } });
    expect(isUseOn(u, "anthropic", "chat")).toBe(false);
    expect(isUseOn(u, "anthropic", "memory")).toBe(true);
    expect(isUseOn(u, "deepgram", "dictation")).toBe(true);
  });
  it("treats a corrupt file as everything on and names the refusal", () => {
    const f = join(mkdtempSync(join(tmpdir(), "uses-")), "k.json");
    writeFileSync(f, "{nope");
    expect(readKeyUses(f)).toEqual({});
    expect(useOffMessage("anthropic", "chat")).toBe("Chat is off for the Anthropic key. Turn it on in Settings → Connections.");
  });
});

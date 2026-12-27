import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadWolfConfig } from "./config.js";

const dir = mkdtempSync(join(tmpdir(), "harness-config-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes <home>/wolf.yaml with <home>/den and points WOLF_DEN at it, as the VPS layout does. */
function wolfHome(yaml: string): void {
  const home = mkdtempSync(join(dir, "wolf-"));
  mkdirSync(join(home, "den"));
  writeFileSync(join(home, "wolf.yaml"), yaml);
  process.env.WOLF_DEN = join(home, "den");
}

describe("loadWolfConfig (harness)", () => {
  it("reads the wolf's domains from workspaces:, the first one being the default domain", async () => {
    wolfHome("name: w\nworkspaces: [a, b]\n");
    const config = await loadWolfConfig();
    expect(config.domains).toEqual(["a", "b"]);
    expect(config.memory?.defaultDomain).toBe("a");
  });

  it("refuses the legacy domains: key with the rename message", async () => {
    wolfHome("name: w\ndomains: [a]\n");
    await expect(loadWolfConfig()).rejects.toThrow("wolf.yaml uses `domains:`; rename it to `workspaces:`");
  });
});

/** Hub credentials for the wolfpack-kb CLI (work-wolfpack-O8OuSQ8): a token is only sent to the hub it was issued for. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveHubCreds } from "./hub-client.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
function paired(): string {
  const d = mkdtempSync(join(tmpdir(), "kb-hubjson-"));
  dirs.push(d);
  writeFileSync(join(d, "hub.json"), JSON.stringify({ hubUrl: "http://paired.example:3142/", token: "paired-token" }));
  return d;
}

describe("resolveHubCreds", () => {
  it("uses the paired hub.json url and token together", () => {
    expect(resolveHubCreds({ WORKERD_CONFIG_DIR: paired() })).toEqual({ url: "http://paired.example:3142", token: "paired-token" });
  });

  it("never sends the paired token to a url from KB_HUB_URL: the owner token is then required", () => {
    const env = { WORKERD_CONFIG_DIR: paired(), KB_HUB_URL: "http://elsewhere.example" };
    expect(() => resolveHubCreds(env)).toThrow(/KB_OWNER_TOKEN is required/);
    expect(resolveHubCreds({ ...env, KB_OWNER_TOKEN: "owner" })).toEqual({ url: "http://elsewhere.example", token: "owner" });
  });
});

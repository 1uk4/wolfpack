import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginCmd, profileLs, profileRm, profileUse, whoamiCmd, type AuthDeps } from "./auth.js";

let dir: string;
let out: string[];
let seen: { url: string; body: string; auth: string | null }[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wp-auth-"));
  out = [];
  seen = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const deps = (): AuthDeps => ({
  home: dir,
  tokens: { env: { XDG_STATE_HOME: join(dir, "state") }, home: dir, platform: "linux", exec: () => ({ status: 1, stdout: "" }) },
  fetch: (async (url: string, init: RequestInit) => {
    seen.push({ url, body: String(init.body), auth: new Headers(init.headers).get("authorization") });
    return new Response(JSON.stringify({ token: "tok-secret-123", tokenId: "t1" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch,
  out: (s) => out.push(s),
  promptCode: async () => "PAIR-1234",
});

describe("login and whoami", () => {
  it("pairs, saves the remote profile and token, and never prints the token", async () => {
    await loginCmd(deps(), { hub: "https://hub.example.test" });
    expect(seen[0]!.url).toBe("https://hub.example.test/v1/pair");
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ code: "PAIR-1234", kind: "console" });
    expect(readFileSync(join(dir, ".wolfpack", "cli.yaml"), "utf8")).toContain("remote:\n    hub: https://hub.example.test");
    expect(readFileSync(join(dir, "state", "wolfpack", "tokens.json"), "utf8")).toContain("tok-secret-123");

    await whoamiCmd(deps(), { profile: "remote" });
    expect(out.join("")).toContain("token: file");
    expect(out.join("")).toContain("hub: https://hub.example.test");
    expect(out.join("")).not.toContain("tok-secret-123");
  });

  it("under --json each verb writes exactly one JSON value to stdout and no token", async () => {
    await loginCmd(deps(), { hub: "https://hub.example.test", code: "PAIR-1234" }, true);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toEqual({ profile: "remote", hub: "https://hub.example.test", tokenStore: "file" });
    out.length = 0;
    await whoamiCmd(deps(), { profile: "remote" }, true);
    expect(JSON.parse(out.join(""))).toEqual({ profile: "remote", hub: "https://hub.example.test", workspace: null, token: "file" });
    out.length = 0;
    profileLs(deps(), true);
    expect(JSON.parse(out.join(""))).toContainEqual(expect.objectContaining({ name: "remote", hub: "https://hub.example.test" }));
    out.length = 0;
    profileUse(deps(), "remote", true);
    expect(JSON.parse(out.join(""))).toEqual({ default: "remote" });
    out.length = 0;
    profileRm(deps(), "remote", true);
    expect(JSON.parse(out.join(""))).toEqual({ removed: "remote" });
  });

  it("login --json without --code is a usage error instead of a prompt", async () => {
    await expect(loginCmd(deps(), { hub: "https://hub.example.test" }, true)).rejects.toMatchObject({ name: "UsageError" });
  });
});

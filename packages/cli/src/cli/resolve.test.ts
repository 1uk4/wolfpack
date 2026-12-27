import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveProfile, setDefaultProfile } from "./profiles.js";
import { resolveAuth, resolveClient, type ResolveDeps } from "./resolve.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wp-res-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const deps = (warnings: string[]): ResolveDeps => ({
  home,
  tokens: { env: {}, home, platform: "linux", exec: () => ({ status: 1, stdout: "" }) },
  warn: (m) => warnings.push(m),
});

describe("resolveClient", () => {
  it("warns when a token goes to a non-loopback http hub, and only then", () => {
    const w: string[] = [];
    resolveClient({ hub: "http://hub.example.test:3142", token: "t" }, deps(w));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/plain http/);
    resolveClient({ hub: "https://hub.example.test", token: "t" }, deps(w));
    resolveClient({ hub: "http://127.0.0.1:3142", token: "t" }, deps(w));
    resolveClient({ hub: "http://hub.example.test", token: undefined }, deps(w));
    expect(w).toHaveLength(1);
  });

  it("resolveAuth callers get the warning too, once per process; 127/8, ::1 and localhost are loopback", () => {
    const w: string[] = [];
    resolveAuth({ hub: "http://hub-once.example.test:3142", token: "t" }, deps(w));
    resolveAuth({ hub: "http://hub-once.example.test:3142", token: "t" }, deps(w));
    expect(w).toHaveLength(1);
    for (const hub of ["http://127.0.0.2:1", "http://[::1]:1", "http://localhost.:1", "http://localhost:1"]) resolveAuth({ hub, token: "t" }, deps(w));
    expect(w).toHaveLength(1);
  });
});

describe("joined hub fallback", () => {
  const joinedHub = { hubUrl: "https://hub.joined.test", token: "worker-tok" };
  it("uses the paired hub and its token when nothing else names a hub or token", () => {
    const r = resolveAuth({}, { ...deps([]), joinedHub });
    expect([r.hub, r.token]).toEqual(["https://hub.joined.test", "worker-tok"]);
  });
  it("never sends the paired token to a hub given with --hub", () => {
    const r = resolveAuth({ hub: "https://other.test" }, { ...deps([]), joinedHub });
    expect([r.hub, r.token]).toEqual(["https://other.test", undefined]);
  });
  it("prefers an explicit --token over the paired one", () => {
    expect(resolveAuth({ token: "mine" }, { ...deps([]), joinedHub }).token).toBe("mine");
  });
  it("ignores the paired hub when --profile is given", () => {
    const r = resolveAuth({ profile: "local" }, { ...deps([]), joinedHub });
    expect(r.hub).not.toBe("https://hub.joined.test");
    expect(r.token).toBeUndefined();
  });
  it("ignores the paired hub when a default profile exists", () => {
    saveProfile(home, "mine", { hub: "https://mine.test" });
    setDefaultProfile(home, "mine");
    const r = resolveAuth({}, { ...deps([]), joinedHub });
    expect([r.hub, r.token]).toEqual(["https://mine.test", undefined]);
  });
});

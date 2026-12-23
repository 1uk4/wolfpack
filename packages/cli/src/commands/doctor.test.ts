import { describe, expect, it } from "vitest";
import { doctorCmd, doctorExit, formatDoctor, runDoctor, type DoctorDeps } from "./doctor.js";

const good = (over: Partial<DoctorDeps> = {}): DoctorDeps => ({
  platform: "darwin",
  nodeVersion: "22.18.0",
  env: { ANTHROPIC_API_KEY: "sk-x" },
  home: "/h/.wolfpack",
  userHome: "/h",
  repoRoot: "/r",
  run: async () => ({ code: 0, out: "1.0" }),
  exists: () => true,
  readFile: () => undefined,
  homeWritable: () => true,
  portFree: async () => true,
  reach: async () => true,
  ports: { console: 3300, wolfd: 3141 },
  ...over,
});
const by = async (d: DoctorDeps) => Object.fromEntries((await runDoctor(d)).map((r) => [r.id, r]));

describe("wolfpack doctor", () => {
  it("passes everything on a ready machine, exit 0", async () => {
    const r = await runDoctor(good());
    expect(r.every((c) => c.status === "pass")).toBe(true);
    expect(doctorExit(r)).toBe(0);
  });
  it("rejects Node 22.17 and accepts 23.0", async () => {
    expect((await by(good({ nodeVersion: "22.17.9" }))).node!.status).toBe("fail");
    expect((await by(good({ nodeVersion: "23.0.0" }))).node!.status).toBe("pass");
  });
  it("names the fix for missing pnpm, git and Xcode tools", async () => {
    const r = await by(good({ run: async () => null }));
    expect(r.pnpm!.fix).toBe("corepack enable (or npm i -g pnpm)");
    expect(r.git!.fix).toBe("xcode-select --install");
    expect(r["xcode-clt"]!.fix).toBe("xcode-select --install");
  });
  it("skips the Xcode check off macOS", async () => {
    expect((await by(good({ platform: "linux" })))["xcode-clt"]).toBeUndefined();
  });
  it("fails when the console's next is not installed, with pnpm install", async () => {
    const r = await by(good({ exists: (p) => !p.includes("apps/console") }));
    expect(r.console!.fix).toBe("pnpm install");
  });
  it("fails the built check and says pnpm build", async () => {
    const r = await by(good({ exists: () => false }));
    expect(r.built!.fix).toBe("pnpm build");
  });
  it("accepts the key from <home>/.env but not an empty one", async () => {
    const e = (readFile: DoctorDeps["readFile"]) =>
      by(
        good({ env: {}, exists: (p) => !p.includes(".claude"), run: async (c) => (c === "security" ? { code: 44, out: "" } : { code: 0, out: "" }), readFile }),
      );
    expect((await e(() => "ANTHROPIC_API_KEY=sk-1\n")).credential!.status).toBe("pass");
    const empty = (await e(() => "ANTHROPIC_API_KEY=\n")).credential!;
    expect(empty.status).toBe("warn");
    expect(empty.fix).toBe("add ANTHROPIC_API_KEY=... to /h/.wolfpack/.env");
  });
  it("warns, not passes, when only a Claude subscription login exists (credentials file, keychain, or token env)", async () => {
    const nokey = { env: {} as Record<string, string>, run: async (c: string) => (c === "security" ? { code: 44, out: "" } : { code: 0, out: "" }) };
    const file = (await by(good({ ...nokey, exists: (p) => p === "/h/.claude/.credentials.json" }))).credential!;
    expect(file.status).toBe("warn");
    expect(file.message).toBe("no API key; using Claude subscription (run `wolfpack up --subscription`)");
    const none = (await by(good({ ...nokey, exists: (p) => !p.includes(".claude") }))).credential!;
    expect(none.status).toBe("warn");
    expect(none.message).toBe("no API key yet: paste it in the console after `wolfpack up`");
    const keychain = good({ env: {}, exists: (p) => !p.includes(".claude"), run: async () => ({ code: 0, out: "" }) });
    expect((await by(keychain)).credential!.status).toBe("warn");
    const linux = { ...keychain, platform: "linux" };
    expect((await by(linux)).credential!.status).toBe("warn");
    const token = good({ ...nokey, env: { CLAUDE_CODE_OAUTH_TOKEN: "t" }, exists: (p) => !p.includes(".claude") });
    expect((await by(token)).credential!.status).toBe("warn");
  });
  it("fails when the home is not writable", async () => {
    expect((await by(good({ homeWritable: () => false }))).home!.status).toBe("fail");
  });
  it("fails for a busy port, naming it", async () => {
    const r = await by(good({ portFree: async (p) => p !== 3141 }));
    expect(r["port-wolfd"]!.message).toContain("3141");
    expect(r["port-wolfd"]!.status).toBe("fail");
    expect(r["port-console"]!.status).toBe("pass");
  });
  it("only warns when the network is down, exit stays 0", async () => {
    const r = await runDoctor(good({ reach: async () => false }));
    expect(r.find((c) => c.id === "network")!.status).toBe("warn");
    expect(doctorExit(r)).toBe(0);
  });
  it("prints one line per check with an indented fix under failures", async () => {
    const txt = formatDoctor(await runDoctor(good({ exists: () => false, env: {}, readFile: () => undefined })));
    expect(txt).toContain("✗ not built: packages/cli/dist/bin/wolfpack.js, packages/wolfd/dist/bin/wolfd.js\n    fix: pnpm build");
    expect(txt).toContain("✓ Node 22.18.0");
  });
  it("--json writes one object and returns exit 1 on failure", async () => {
    const out: string[] = [];
    const code = await doctorCmd({ json: true }, good({ nodeVersion: "20.0.0" }), (s) => out.push(s));
    expect(code).toBe(1);
    const j = JSON.parse(out[0]!);
    expect(j.ok).toBe(false);
    expect(j.checks[0]).toEqual({
      id: "node",
      status: "fail",
      message: "Node 20.0.0 is too old (need >= 22.18)",
      fix: "install Node 22.18 or newer: https://nodejs.org (or nvm install 22)",
    });
  });
});

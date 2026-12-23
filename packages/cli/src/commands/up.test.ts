import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultModels, localChildEnv, mergeEnvLine, resolveUpOptions, scaffoldWolf, writeEnvKey } from "./up.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "up-"));

describe("wolfpack up", () => {
  it("writes the key to .env with mode 600 and keeps the other lines", () => {
    const f = path.join(tmp(), ".env");
    fs.writeFileSync(f, "FOO=1\nANTHROPIC_API_KEY=old\nBAR=2\n", { mode: 0o644 });
    writeEnvKey(f, "ANTHROPIC_API_KEY", "sk-new");
    expect(fs.readFileSync(f, "utf8")).toBe("FOO=1\nANTHROPIC_API_KEY=sk-new\nBAR=2\n");
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(mergeEnvLine("", "A", "b")).toBe("A=b\n");
  });

  it("scaffolds one wolf once and never overwrites its identity", () => {
    const home = tmp();
    const a = scaffoldWolf({ home, wolf: "scout", subscription: false });
    expect(a.created).toBe(true);
    fs.writeFileSync(path.join(a.dir, "agent/AGENTS.md"), "mine");
    const b = scaffoldWolf({ home, wolf: "scout", subscription: false });
    expect(b.created).toBe(false);
    expect(fs.readFileSync(path.join(a.dir, "agent/AGENTS.md"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(a.dir, "wolf.yaml"), "utf8")).toContain('name: "scout"\n');
  });

  it("drops inherited hub settings so a local wolfd does no hub lookups", () => {
    const out = localChildEnv({ WORK_ENDPOINT: "http://h", WORK_TOKEN: "t", WOLFPACK_HUB_URL: "u", ANTHROPIC_API_KEY: "k", PATH: "/bin" });
    expect(out).toEqual({ ANTHROPIC_API_KEY: "k", PATH: "/bin" });
  });

  it("generates an api table by default and a subscription table on request", () => {
    expect(JSON.parse(defaultModels(false)).transport).toBe("api");
    expect(JSON.parse(defaultModels(true)).transport).toBe("subscription");
  });

  it("resolves ports from flags over env and rejects bad or equal ports", () => {
    const o = resolveUpOptions({ "console-port": 4000 }, { WOLFPACK_UP_CONSOLE_PORT: "5000", WOLFPACK_HOME: "/h" }, "/x");
    expect([o.consolePort, o.wolfdPort, o.home, o.wolf]).toEqual([4000, 3141, "/h", "scout"]);
    expect(() => resolveUpOptions({ "wolfd-port": 99999 }, {}, "/x")).toThrow(/not a port/);
    expect(() => resolveUpOptions({ "wolfd-port": 4000, "console-port": 4000 }, {}, "/x")).toThrow(/must differ/);
  });
});

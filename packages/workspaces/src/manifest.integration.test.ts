import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadManifest, makeTempRepo, manifestDigest, manifestRef, parseManifest, type TempRepo } from "./index.js";

const OK = `name: wp
origin: git@example.com:x/y.git
base: stable
setup:
  - run: ["pnpm", "install", "--frozen-lockfile"]
    name: install
env:
  - ANTHROPIC_API_KEY
hints:
  ignore: ["dist"]
`;
let t: TempRepo | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

describe("workspace manifest", () => {
  it("parses a valid manifest and defaults the step timeout to 600 s", () => {
    const m = parseManifest(OK);
    expect(m.name).toBe("wp");
    expect(m.env).toEqual(["ANTHROPIC_API_KEY"]);
    expect(m.setup[0]).toEqual({ run: ["pnpm", "install", "--frozen-lockfile"], timeoutSec: 600, name: "install" });
  });
  it("rejects env values, shell-string run and missing required keys", () => {
    expect(() => parseManifest(OK.replace("- ANTHROPIC_API_KEY", "- ANTHROPIC_API_KEY=sk-123"))).toThrow(/env/);
    expect(() => parseManifest(OK.replace(`["pnpm", "install", "--frozen-lockfile"]`, `"pnpm install"`))).toThrow(/run/);
    expect(() => parseManifest("name: x\n")).toThrow(/origin/);
  });
  it("loads from the repo and builds manifestRef as path@HEAD", async () => {
    t = makeTempRepo("m");
    const sha = t.commitFile(".wolfpack/workspace.yaml", OK);
    expect((await loadManifest(t.dir)).base).toBe("stable");
    expect(await manifestRef(t.dir)).toBe(`.wolfpack/workspace.yaml@${sha}`);
  });
  it("rejects bad names, option-like bases, oversized timeouts and too many steps", () => {
    expect(() => parseManifest(OK.replace("name: wp", "name: a/b"))).toThrow(/name/);
    expect(() => parseManifest(OK.replace("base: stable", "base: -x"))).toThrow(/base/);
    expect(() => parseManifest(OK.replace("name: install", "name: install\n    timeoutSec: 99999"))).toThrow(/timeoutSec/);
    const many = "setup:\n" + Array.from({ length: 51 }, () => '  - run: ["true"]').join("\n") + "\n";
    expect(() => parseManifest(OK.replace(/setup:[\s\S]*?env:/, many + "env:"))).toThrow(/setup/);
  });
  it("loadManifest reads the committed HEAD version, not the working tree", async () => {
    t = makeTempRepo("m");
    t.commitFile(".wolfpack/workspace.yaml", OK);
    writeFileSync(join(t.dir, ".wolfpack/workspace.yaml"), OK.replace("base: stable", "base: evil"));
    expect((await loadManifest(t.dir)).base).toBe("stable");
  });
  it("manifestDigest is stable for the same content and changes with setup, origin, base or env", () => {
    const d = manifestDigest(parseManifest(OK));
    expect(manifestDigest(parseManifest(OK.replace("name: wp", "name: other")))).toBe(d);
    expect(manifestDigest(parseManifest(OK.replace("--frozen-lockfile", "--x")))).not.toBe(d);
    expect(manifestDigest(parseManifest(OK.replace("ANTHROPIC_API_KEY", "OTHER")))).not.toBe(d);
    expect(manifestDigest(parseManifest(OK.replace("base: stable", "base: main")))).not.toBe(d);
  });
});

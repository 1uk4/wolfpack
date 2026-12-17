import { afterEach, describe, expect, it } from "vitest";
import { loadManifest, makeTempRepo, manifestRef, parseManifest, type TempRepo } from "./index.js";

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
afterEach(() => { t?.cleanup(); t = undefined; });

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
    expect(loadManifest(t.dir).base).toBe("stable");
    expect(await manifestRef(t.dir)).toBe(`.wolfpack/workspace.yaml@${sha}`);
  });
});

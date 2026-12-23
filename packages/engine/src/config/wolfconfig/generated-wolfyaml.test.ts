import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadWolfConfig } from "./load.js";

const root = path.resolve(__dirname, "../../../../..");
const load = (text: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wolfyaml-"));
  const file = path.join(dir, "wolf.yaml");
  fs.writeFileSync(file, text);
  return loadWolfConfig(file, { home: dir });
};

describe("generated wolf.yaml files use the v2 keys", () => {
  it("the release template loads with no legacy warnings", () => {
    const r = load(fs.readFileSync(path.join(root, "deploy/release/templates/wolf.yaml"), "utf8"));
    expect(r.warnings).toEqual([]);
  });

  it("the dev-stack scaffold loads with no legacy warnings", async () => {
    // @ts-expect-error plain .mjs script
    const dev = await import("../../../../devtools/src/stack/dev-stack.mjs");
    const r = load(dev.wolfYaml("alpha", "/tmp/alpha"));
    expect(r.warnings).toEqual([]);
    expect(r.config.capability.workspace).toBe("/tmp/alpha/workspace");
  });
});

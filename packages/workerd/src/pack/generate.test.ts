import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWolfConfig } from "@wolfpack/engine";
import { LocalFileSchema, PackFileSchema } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { generateWolfYaml } from "./generate.js";

const pack = PackFileSchema.parse({
  version: 1,
  revision: 2,
  pack: { id: "demo", name: "Demo pack", owner: "owner" },
  machines: { mac: { roles: ["worker"], channel: "main" }, other: { roles: ["worker"] } },
  plugins: { "my-provider": { source: "plugins/my-provider" } },
  wolves: {
    alpha: {
      machine: "mac",
      persona: { identity: "wolves/alpha/AGENTS.md", color: "amber" },
      tools: ["coding"],
      roles: { acme: "contributor", personal: "librarian" },
      reads: ["acme", "personal"],
      plugins: ["my-provider"],
      runtime: { subagents: 3, memory: { consolidation: { trigger: "hybrid" } } },
    },
    ranger: { machine: "other" },
    drifter: {},
    old: { machine: "mac", status: "retired" },
  },
});
const local = LocalFileSchema.parse({ version: 1, machine: "mac", base: "/base", cwd: { alpha: "/work/alpha" }, ports: { alpha: 7421 } });

describe("generateWolfYaml", () => {
  it("builds a wolf.yaml from pack.yaml and local.yaml (worked example)", () => {
    expect(generateWolfYaml(pack, local, "alpha").yaml).toBe(`name: alpha
workspaces:
  - acme
  - personal
tools:
  - coding
color: amber
identity: /base/wolves/alpha/AGENTS.md
cwd: /work/alpha
plugins:
  - my-provider
serve:
  port: 7421
subagents:
  maxRunning: 3
memory:
  consolidation:
    trigger: hybrid
  librarian: true
`);
  });

  it("round-trips through the wolf config loader: cwd, reads and the subagent cap arrive", () => {
    const dir = mkdtempSync(join(tmpdir(), "gen-wolf-"));
    const file = join(dir, "wolf.yaml");
    writeFileSync(file, generateWolfYaml(pack, local, "alpha").yaml);
    const { config, warnings } = loadWolfConfig(file, { home: dir });
    expect(config.identity.domains).toEqual(["acme", "personal"]);
    expect(config.capability.workspace).toBe("/work/alpha");
    expect(config.subagents).toEqual({ maxRunning: 3 });
    expect(config.memory.librarian).toBe(true);
    expect(warnings.filter((w) => /legacy/.test(w))).toEqual([]);
  });

  it("writes the worktree block under its own top-level `worktree:` key and keeps `workspaces:` as the reads list", () => {
    const dir = mkdtempSync(join(tmpdir(), "gen-wolf-"));
    const file = join(dir, "wolf.yaml");
    const g = generateWolfYaml(pack, local, "alpha", { root: "/work/trees", autosquash: true });
    writeFileSync(file, g.yaml);
    expect(g.object.worktree).toEqual({ root: "/work/trees", autosquash: true });
    expect(g.object.workspaces).toEqual(["acme", "personal"]);
    expect(g.object.domains).toBeUndefined();
    const { config, warnings } = loadWolfConfig(file, { home: dir });
    expect(config.identity.domains).toEqual(["acme", "personal"]);
    expect(warnings.filter((w) => /legacy|ignored|unknown/i.test(w))).toEqual([]);
  });

  it("refuses a wolf on another machine, with no machine, retired, or missing from the pack", () => {
    expect(() => generateWolfYaml(pack, local, "ranger")).toThrow(/belongs to machine "other"/);
    expect(() => generateWolfYaml(pack, local, "drifter")).toThrow(/has no machine/);
    expect(() => generateWolfYaml(pack, local, "old")).toThrow(/is retired/);
    expect(() => generateWolfYaml(pack, local, "ghost")).toThrow(/no wolf "ghost"/);
  });

  it("needs local.base for a relative path, and keeps absolute ones", () => {
    const noBase = LocalFileSchema.parse({ version: 1, machine: "mac", cwd: { alpha: "/work/alpha" } });
    expect(() => generateWolfYaml(pack, noBase, "alpha")).toThrow(/relative and local.yaml has no base/);
  });
});

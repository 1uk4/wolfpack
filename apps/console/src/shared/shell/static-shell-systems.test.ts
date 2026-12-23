/** The static shell's systems: every manifest is committed (an ignore rule once dropped `knowledge/`), and every address the shell hands out resolves to a route. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { systems } from "../../../static-shell/systems.ts";
import { SYSTEM_IDS } from "../manifest.ts";
import { resolveHash } from "./hash-router.ts";
import { oldLocationTarget } from "./old-paths.ts";

const consoleDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("static shell systems", () => {
  for (const id of SYSTEM_IDS) {
    it(`${id}: manifest exists and is not git-ignored`, () => {
      const file = join(consoleDir, "src", "systems", id, "index.ts");
      assert.ok(existsSync(file), `missing ${file}`);
      const r = spawnSync("git", ["check-ignore", "-q", file], { cwd: consoleDir });
      assert.notEqual(r.status, 0, `src/systems/${id}/index.ts is git-ignored`);
    });
  }

  it("every link helper of every manifest resolves to a route", () => {
    for (const s of systems) {
      for (const [name, link] of Object.entries(s.links as Record<string, (...a: string[]) => string>)) {
        const hash = link("alpha", "ranger", "howler");
        const hit = resolveHash(hash, systems);
        assert.equal(hit.kind, "route", `${s.id}.links.${name}() = ${hash} does not resolve`);
      }
    }
  });

  it("the sidebar has no Workspace entry and no /workspace route (Pack → Domains is the workspace UI)", () => {
    const labels = systems.flatMap((s) => s.nav.map((n) => n.label));
    assert.ok(!labels.includes("Workspace"), `nav still lists Workspace: ${labels.join(", ")}`);
    const paths = systems.flatMap((s) => s.routes.map((r) => r.path));
    assert.ok(!paths.includes("/workspace"), "a /workspace route is still registered");
  });

  it("/workspace redirects to Pack → Domains", () => {
    assert.equal(oldLocationTarget("/workspace", "", ""), "/#/pack?section=domains");
  });

  it("old console paths land on addresses the shell resolves", () => {
    const old = [
      "/work/alpha",
      "/kb/entry/alpha",
      "/kb/work/alpha",
      "/wolf/ranger",
      "/wolf/ranger/thread/t1",
      "/wolf/ranger/memory/topic/t1",
      "/pack/updates",
      "/pack/wolves/acme/ranger",
      "/graph",
      "/pipeline",
      "/kb-activity",
      "/chat/new",
      "/settings",
      "/prompts",
      "/work",
    ];
    for (const path of old) {
      const target = oldLocationTarget(path, "", "");
      assert.ok(target, `${path} has no redirect`);
      const hit = resolveHash(target.slice(target.indexOf("#")), systems);
      assert.equal(hit.kind, "route", `${path} → ${target} does not resolve`);
    }
  });
});

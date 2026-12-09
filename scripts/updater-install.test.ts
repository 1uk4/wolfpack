import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = path.join(import.meta.dirname, "..", "deploy", "auto-update", "install-updater.sh");
const rules = fs.readFileSync(path.join(import.meta.dirname, "..", "infra", "wolves", "50-workerd-wolves.rules"), "utf8");
let tmp: string;
beforeEach(() => (tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "updater-install-")))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function bundle(tag: string) {
  const src = path.join(tmp, `src-${tag}`);
  fs.mkdirSync(src);
  for (const f of ["auto-update.mjs", "release-components.json", "deploy-release.sh", "50-workerd-wolves.rules"]) fs.writeFileSync(path.join(src, f), `${f} ${tag}\n`);
  return src;
}
const install = (src: string, dest: string) => spawnSync("bash", [script, src, dest], { encoding: "utf8" });

describe("install-updater.sh", () => {
  it("puts the release's updater files in place and keeps the previous set in <dest>.prev", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    expect(install(bundle("v1"), dest).status).toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v1\n");
    expect(fs.statSync(path.join(dest, "deploy-release.sh")).mode & 0o111).not.toBe(0);
    expect(install(bundle("v2"), dest).status).toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v2\n");
    expect(fs.readFileSync(`${dest}.prev/auto-update.mjs`, "utf8")).toBe("auto-update.mjs v1\n");
  });

  it("changes nothing when a file is missing from the release", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    install(bundle("v1"), dest);
    const bad = bundle("v2");
    fs.rmSync(path.join(bad, "release-components.json"));
    expect(install(bad, dest).status).not.toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v1\n");
  });
});

describe("50-workerd-wolves.rules", () => {
  it("lets workerd-wolves start the update-now units, and the pattern names only those four components", () => {
    expect(rules).toContain("wolfpack-auto-update-now@(hubd|workerd|console|wolfd)\\.service");
  });
});

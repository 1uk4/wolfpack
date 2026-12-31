// wolfpack-test: no-cache
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = mkdtempSync(join(tmpdir(), "tt-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function run(name: string, expected: number) {
  const project = join(base, name);
  const temp = join(base, `${name}-tmp`);
  mkdirSync(project);
  mkdirSync(temp);
  const config = { test: { globals: true, include: ["*.test.mjs"], globalSetup: [join(repo, "vitest.global-setup.ts")] } };
  writeFileSync(join(project, "vitest.config.mjs"), `export default ${JSON.stringify(config)};\n`);
  writeFileSync(
    join(project, "a.test.mjs"),
    `import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
it("leaves temp folders behind", () => {
  mkdtempSync(tmpdir() + "/left-");
  execFileSync(process.execPath, ["-e", "require('fs').mkdtempSync(require('os').tmpdir() + '/child-')"]);
  expect(1).toBe(${expected});
});\n`,
  );
  const r = spawnSync(process.execPath, [join(repo, "node_modules/vitest/vitest.mjs"), "run", "--root", project], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp },
  });
  return { status: r.status, left: readdirSync(temp) };
}

describe("temp files of a test run", () => {
  it.each([
    ["passing", 1, 0],
    ["failing", 2, 1],
  ])("are gone after a %s run", (name, expected, status) => {
    expect(run(name, expected)).toEqual({ status, left: [] });
  });
});

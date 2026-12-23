/** Seam: the check-ui CLI against fixture trees. Protects the warn-only UI guard (work-wolfpack-RnXVVtm). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-ui.mjs");

function fixture(files: Record<string, string>, allow: object = {}) {
  const root = mkdtempSync(join(tmpdir(), "check-ui-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  const allowFile = join(root, "allow.json");
  writeFileSync(allowFile, JSON.stringify(allow));
  const run = (...extra: string[]) => spawnSync("node", [script, "--root", root, "--allow", allowFile, ...extra], { encoding: "utf8" });
  return { run, allowFile };
}

const cases: Record<string, string> = {
  "raw-colour": `const a = <div style={{ color: "#ff0000" }} />;`,
  "tw-arbitrary-colour": `const a = <div className="bg-[#123456]" />;`,
  "tw-palette-colour": `const a = <div className="text-red-600" />;`,
  "raw-range": `const a = <input type="range" />;`,
  "raw-select": `const a = <select />;`,
  "raw-switch": `const a = <button role="switch" />;`,
  "max-w": `const a = <div className="max-w-3xl" />;`,
  "z-arbitrary": `const a = <div className="z-[999]" />;`,
};

describe("check-ui", () => {
  for (const [rule, code] of Object.entries(cases)) {
    it(`flags ${rule} with file:line and exits 0 in warn mode`, () => {
      const r = fixture({ "src/app/page.tsx": `\n${code}\n` }).run();
      assert.equal(r.status, 0);
      assert.match(r.stdout, new RegExp(`src/app/page\\.tsx:2 ${rule} `));
    });
  }

  it('flags a "use client" that is not the first statement, and accepts one after comments', () => {
    const bad = fixture({ "src/app/a.tsx": `import x from "y";\n"use client";\nexport const a = 1;\n` }).run();
    assert.match(bad.stdout, /src\/app\/a\.tsx:2 use-client-first /);
    const ok = fixture({ "src/app/b.tsx": `// header\n/* c\n d */\n"use client";\nimport x from "y";\n` }).run();
    assert.match(ok.stdout, /0 new offender/);
  });

  it("flags a full-screen fixed surface in a file with no safe-area utility, and accepts one that has it", () => {
    const bad = fixture({ "src/app/a.tsx": `const a = <div className="fixed inset-0 z-40">x</div>;` }).run();
    assert.match(bad.stdout, /src\/app\/a\.tsx:1 safe-area /);
    const ok = fixture({
      "src/app/b.tsx": `const a = <div className="fixed inset-0 pt-safe">x</div>;`,
      "src/app/c.tsx": `const a = <div data-safe-backdrop className="fixed inset-0 bg-black/40" />;`,
    }).run();
    assert.match(ok.stdout, /0 new offender/);
  });

  it("leaves max-w-full and shared/ui alone", () => {
    const r = fixture({ "src/app/a.tsx": `const a = <div className="max-w-full" />;`, "src/shared/ui/x.tsx": cases["raw-colour"]! }).run();
    assert.match(r.stdout, /0 new offender/);
  });

  it("does not report allowlisted counts, but reports a new one and fails under --strict", () => {
    const files = { "src/app/a.tsx": `${cases["max-w"]!}\n${cases["max-w"]!}` };
    const ok = fixture(files, { "src/app/a.tsx": { "max-w": 2 } });
    assert.match(ok.run("--strict").stdout, /0 new offender/);
    const grown = fixture(files, { "src/app/a.tsx": { "max-w": 1 } });
    const r = grown.run("--strict");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /src\/app\/a\.tsx:2 max-w/);
  });

  it("--update refuses to grow the allowlist, and lowers counts", () => {
    const f = fixture({ "src/app/a.tsx": cases["max-w"]! }, { "src/app/a.tsx": { "max-w": 0 } });
    assert.equal(f.run("--update").status, 1);
    assert.deepEqual(JSON.parse(readFileSync(f.allowFile, "utf8")), { "src/app/a.tsx": { "max-w": 0 } });
    const g = fixture({ "src/app/a.tsx": cases["max-w"]! }, { "src/app/a.tsx": { "max-w": 3 } });
    assert.equal(g.run("--update").status, 0);
    assert.deepEqual(JSON.parse(readFileSync(g.allowFile, "utf8")), { "src/app/a.tsx": { "max-w": 1 } });
  });
});

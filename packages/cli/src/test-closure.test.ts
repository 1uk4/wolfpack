import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openResolver, relatedTests } from "./test-closure.js";

let root: string;
const w = (rel: string, text = "export {};\n") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const closure = (...entries: string[]) => openResolver(root).closure(entries);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "test-closure-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("import closure", () => {
  it("follows re-exports, export *, import type and side-effect imports", () => {
    w("t/a.test.ts", 'import type { T } from "./types.js";\nimport "./side.js";\nexport * from "./star.js";\nexport { x } from "./re.js";\n');
    for (const f of ["types", "side", "star", "re"]) w(`t/${f}.ts`);
    const c = closure("t/a.test.ts");
    expect(c.files).toEqual(["t/a.test.ts", "t/re.ts", "t/side.ts", "t/star.ts", "t/types.ts"]);
    expect(c.unresolved).toEqual([]);
  });

  it("maps .cjs to .cts, tries .tsx and .d.ts", () => {
    w("t/a.test.ts", 'import "./c.cjs";\nimport "./v.js";\nimport "./d.js";\n');
    w("t/c.cts");
    w("t/v.tsx");
    w("t/d.d.ts");
    expect(closure("t/a.test.ts").files).toEqual(["t/a.test.ts", "t/c.cts", "t/d.d.ts", "t/v.tsx"]);
  });

  it("follows tsconfig paths inherited through extends (comments and globs in the json are fine)", () => {
    w("tsconfig.base.json", '{ // base\n "include": ["src/**/*"], "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["lib/*"] } } }');
    w("sub/tsconfig.json", '{ "extends": "../tsconfig.base.json" }');
    w("sub/a.test.ts", 'import "@lib/x";\n');
    w("lib/x.ts");
    const c = closure("sub/a.test.ts");
    expect(c.files).toEqual(["lib/x.ts", "sub/a.test.ts"]);
    expect(c.unresolved).toEqual([]);
  });

  it("is unresolved when a tsconfig cannot be parsed", () => {
    w("tsconfig.json", "{ not json");
    w("a.test.ts", 'import "@lib/x";\n');
    expect(closure("a.test.ts").unresolved.length).toBeGreaterThan(0);
  });

  it("is unresolved for a dynamic import with a computed path", () => {
    w("a.test.ts", "const m = await import(`./${name}.js`);\n");
    expect(closure("a.test.ts").unresolved).toEqual(["a.test.ts: dynamic import with a computed path"]);
  });

  it("is unresolved for import.meta.glob", () => {
    w("a.test.ts", "const m = import.meta.glob('./x/*.ts');\n");
    expect(closure("a.test.ts").unresolved.length).toBe(1);
  });

  it("hashes a file named by a literal in path.join, new URL or a computed read", () => {
    w("t/a.test.ts", "const a = join(__dirname, 'fixtures', 'a.md');\nconst u = new URL('./u.bin', import.meta.url);\nreadFileSync(p, 'utf8');\n");
    w("t/fixtures/a.md", "x");
    w("t/u.bin", "x");
    const c = closure("t/a.test.ts");
    expect(c.unresolved).toEqual([]);
    expect(c.data).toEqual(["t/fixtures", "t/fixtures/a.md", "t/u.bin"].filter((f) => f !== "t/fixtures"));
  });

  it("does not fall back for a computed read of a temp path", () => {
    w("a.test.ts", "readFileSync(join(tmpdir(), name), 'utf8');\n");
    const c = closure("a.test.ts");
    expect(c.unresolved).toEqual([]);
    expect(c.data).toEqual([]);
  });

  it("hashes a file or directory named only by a literal in a helper", () => {
    w("t/a.test.ts", 'import "./h.js";\n');
    w("t/h.ts", "export const d = 'data/sub';\nexport const f = 'README.txt';\n");
    w("t/data/sub/x.bin", "x");
    w("README.txt", "x");
    expect(closure("t/a.test.ts").data).toEqual(["README.txt", "t/data/sub/x.bin"]);
  });

  it("is unresolved when a named directory is over the cap", () => {
    w("t/a.test.ts", "const d = 'big';\n");
    for (let i = 0; i < 201; i++) w(`t/big/${i}.txt`, "x");
    expect(closure("t/a.test.ts").unresolved.length).toBe(1);
  });

  it("does not treat Array.join as a path join", () => {
    w("a.test.ts", 'const s = ["a", "b"].join(", ");\n');
    expect(closure("a.test.ts").unresolved).toEqual([]);
  });

  it("still sees an import after a string holding /* or //", () => {
    w("a.test.ts", 'const s = "/*";\nconst u = "http://x";\nimport "./after.js";\n// */\n');
    w("after.ts");
    expect(closure("a.test.ts").files).toEqual(["a.test.ts", "after.ts"]);
  });

  it("reads nested templates and a non-null division without giving up", () => {
    w("a.test.ts", 'const s = `a ${x ? `b ${y}` : "c"} d`;\nconst r = arr[i]! / n![0];\nimport "./after.js";\n');
    w("after.ts");
    const c = closure("a.test.ts");
    expect(c.unresolved).toEqual([]);
    expect(c.files).toEqual(["a.test.ts", "after.ts"]);
  });

  it("follows the imports of a code file named by a literal", () => {
    w("t/a.test.ts", "const s = 'scripts/x.mjs';\n");
    w("scripts/x.mjs", 'import "../lib/y.js";\n');
    w("lib/y.ts");
    const c = closure("t/a.test.ts");
    expect(c.files).toEqual(["lib/y.ts", "scripts/x.mjs", "t/a.test.ts"]);
    expect(c.unresolved).toEqual([]);
  });

  it("is unresolved when a literal names a script it cannot follow", () => {
    w("t/a.test.ts", "const s = 'bin/run.sh';\n");
    w("bin/run.sh", "echo");
    expect(closure("t/a.test.ts").unresolved.length).toBe(1);
  });

  it("still collects a literal that follows a multi-line template", () => {
    w("t/a.test.ts", "const t = `line one\n${x}\nline three`;\nconst f = 'fixtures/a.md';\n");
    w("fixtures/a.md", "x");
    expect(closure("t/a.test.ts").data).toEqual(["fixtures/a.md"]);
  });

  it("resolves a literal against the console cwd for console entries", () => {
    w("apps/console/tests/a.test.ts", "const f = 'public/x.txt';\n");
    w("apps/console/public/x.txt", "x");
    expect(closure("apps/console/tests/a.test.ts").data).toEqual(["apps/console/public/x.txt"]);
  });

  it("is unresolved for a .git or node_modules literal", () => {
    w("a.test.ts", "const g = join(root, '.git', 'HEAD');\n");
    w("b.test.ts", "const n = 'node_modules/foo/x.js';\n");
    expect(closure("a.test.ts").unresolved.length).toBe(1);
    expect(closure("b.test.ts").unresolved.length).toBe(1);
  });

  it("is unresolved when fewer imports are found than the source mentions", () => {
    w("a.test.ts", "import x\n  from\n  foo bar baz;\nimport { y } from './ok.js';\n");
    w("ok.ts");
    expect(closure("a.test.ts").unresolved.length).toBe(1);
  });

  it("hashes the directory prefix of a glob literal in a test", () => {
    w("t/a.test.ts", "const g = 'fixtures/**/*.json';\n");
    w("fixtures/sub/a.json", "{}");
    expect(closure("t/a.test.ts").data).toEqual(["fixtures/sub/a.json"]);
  });

  it("is unresolved for a glob literal with no directory prefix", () => {
    w("a.test.ts", "const g = '**/*.ts';\n");
    expect(closure("a.test.ts").unresolved.length).toBe(1);
  });

  it("ignores glob literals in vitest.config.ts", () => {
    w("vitest.config.ts", "export default { test: { exclude: ['**/*.live.test.ts'], include: ['packages/**/*.test.ts'] } };\n");
    w("packages/p/x.test.ts", "export {};\n");
    w("a.test.ts");
    expect(closure("a.test.ts").unresolved).toEqual([]);
  });

  it("does not follow an import that sits in a comment", () => {
    w("a.test.ts", '// import "./no.js";\n/* import "./no2.js"; */\n');
    expect(closure("a.test.ts").files).toEqual(["a.test.ts"]);
  });

  it("follows a symlinked file to its target and the target's imports", () => {
    w("t/a.test.ts", 'import "./link.js";\n');
    w("real/real.ts", 'import "./dep.js";\n');
    w("real/dep.ts");
    symlinkSync(join(root, "real/real.ts"), join(root, "t/link.ts"));
    expect(closure("t/a.test.ts").files).toEqual(["real/dep.ts", "real/real.ts", "t/a.test.ts"]);
  });

  it("hashes a fixtures subdirectory recursively, and gives up on a huge one", () => {
    w("t/a.test.ts");
    w("t/fixtures/deep/x.json", "{}");
    expect(closure("t/a.test.ts").data).toEqual(["t/fixtures/deep/x.json"]);
    for (let i = 0; i < 201; i++) w(`t/fixtures/many/${i}.txt`, "x");
    expect(closure("t/a.test.ts").unresolved.length).toBe(1);
  });

  it("follows the imports of vitest.setup.ts", () => {
    w("vitest.setup.ts", 'import "./setup-dep.js";\n');
    w("setup-dep.ts");
    w("p/a.test.ts");
    expect(closure("p/a.test.ts").files).toEqual(["p/a.test.ts", "setup-dep.ts", "vitest.setup.ts"]);
  });

  describe("workspace packages", () => {
    beforeEach(() => w("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n  - "apps/*"\n'));

    it("reports the built dist of a workspace package the test imports", () => {
      w("packages/lib/package.json", '{ "name": "@x/lib", "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } } }');
      w("packages/lib/dist/index.js");
      w("a.test.ts", 'import "@x/lib";\nimport "vitest";\n');
      const c = closure("a.test.ts");
      expect(c.dist).toEqual(["packages/lib/dist"]);
      expect(c.unresolved).toEqual([]);
    });

    it("is unresolved when the package has no dist, or exports point at src", () => {
      w("apps/web/package.json", '{ "name": "@x/web", "main": "./dist/i.js" }');
      w("packages/lib/package.json", '{ "name": "@x/lib", "exports": "./src/index.ts" }');
      w("packages/lib/src/index.ts");
      w("a.test.ts", 'import "@x/web";\n');
      w("b.test.ts", 'import "@x/lib";\n');
      expect(closure("a.test.ts").unresolved.length).toBe(1);
      expect(closure("b.test.ts").unresolved.length).toBe(1);
    });
  });
});

describe("relatedTests", () => {
  it("matches a changed file given with a ./ prefix or through a symlink", () => {
    w("t/a.test.ts", 'import "./real.js";\n');
    w("t/real.ts");
    expect(relatedTests(root, ["./t/real.ts"], ["t/a.test.ts"]).tests).toEqual(["t/a.test.ts"]);
    symlinkSync(join(root, "t/real.ts"), join(root, "alias.ts"));
    expect(relatedTests(root, ["alias.ts"], ["t/a.test.ts"]).tests).toEqual(["t/a.test.ts"]);
  });
});

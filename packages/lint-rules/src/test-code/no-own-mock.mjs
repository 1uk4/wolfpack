import { inScope, repoPathOf, targetOf } from "../scope.mjs";
import { chain, importsOf, TEST_FILES } from "./shared.mjs";

const at = (code, file = "packages/a/src/x.test.ts") => ({ file, code });

const doc = {
  enforces: "Tests do not mock our own modules: no vi.mock, vi.doMock or mock.module of a relative path, a console @/ path or an @wolfpack/ package.",
  why: "A mocked module of ours is not tested against what it really does (testing.md 3.3).",
  files: TEST_FILES,
  allow: [
    {
      path: "packages/hubd/src/services/kb/kb-activity-async.integration.test.ts",
      module: "@wolfpack/kb-curate/librarian",
      reason: "counts ledger reads; createKbActivity takes no ledger reader",
    },
    {
      path: "packages/kb-curate/src/librarian/sweep/sweep-strip.test.ts",
      module: "@wolfpack/kb-store/store",
      reason: "checks that no entry is read; stripSectionLines takes no entry reader",
    },
    {
      path: "packages/kb-curate/src/librarian/sweep/tick.test.ts",
      module: "../reorg/reorg.js",
      reason: "observes the post-sweep reorg call; runSweepTick takes no reorg",
    },
  ],
  examples: {
    good: [
      at(`vi.mock("node:fs", async () => ({}));`),
      at(`import { mock } from "node:test"; mock.module("ws", {});`),
      at(`vi.fn(); vi.spyOn(console, "log");`),
      at(`vi.mock("./y.js");`, "packages/a/src/x.ts"),
      at(`vi.mock("../reorg/reorg.js");`, "packages/kb-curate/src/librarian/sweep/tick.test.ts"),
    ],
    bad: [
      at(`vi.mock("./y.js");`),
      at(`vi.doMock("../y.js", () => ({}));`),
      at(`vi.mock("@wolfpack/engine");`),
      at(`vi.mock(import("./y.js"));`),
      at(`vi.mock(\`./y.js\`);`),
      at(`import { vi as v } from "vitest"; v.mock("./y.js");`),
      at(`import * as t from "vitest"; t.vi.mock("./y.js");`),
      at(`import { mock } from "node:test"; mock.module("./y.js", {});`),
      at(`import { mock as m } from "node:test"; m.module("./y.js", {});`),
      at(`import * as nt from "node:test"; nt.mock.module("@wolfpack/engine", {});`),
      at(`test("x", (t) => t.mock.module("./y.js", {}));`),
      at(`vi.mock("@/shared/x");`, "apps/console/src/x.test.ts"),
      at(`vi.mock<typeof import("./y.js")>("./y.js");`),
      at(`vi.mock(/* why */ "./y.js");`),
      at(`vi.mock /* why */ ("./y.js");`),
      at(`vi\n  .mock(\n    // why\n    "./y.js",\n  );`),
      at(`vi["mock"]("./y.js");`),
      at(`vi.mock("./other.js");`, "packages/kb-curate/src/librarian/sweep/tick.test.ts"),
    ],
  },
};
const covers = inScope(doc);

const MAY_MOCK = /\b(?:mock|doMock|module)\b["'`]?\s*(?:(?:\]\s*)?(?:\?\.\s*)?\(|[<)!\]]|\/[*/]|as\b)/;

const specOf = (node) => {
  if (node?.type === "ImportExpression") return specOf(node.source);
  if (node?.type === "TemplateLiteral") return node.expressions.length ? undefined : node.quasis[0].value.cooked;
  return typeof node?.value === "string" ? node.value : undefined;
};

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { mock: "Do not mock our own module '{{spec}}': inject the dependency, or use the real one in a temp dir." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    const file = repoPathOf(context.filename);
    if (!covers(file) || !MAY_MOCK.test(context.sourceCode.text)) return {};
    let imported;
    const isMocking = (callee) => {
      const { root, path } = chain(callee);
      const names = [imported.get(root) ?? root, ...path].filter((n) => n !== "*").join(".");
      return /^(vi|vitest)\.(mock|doMock)$|(^|\.)mock\.module$/.test(names);
    };
    return {
      Program(node) {
        imported = importsOf(node, /^(vitest|node:test)$/);
      },
      CallExpression(node) {
        const spec = specOf(node.arguments[0]);
        if (spec === undefined || !(spec.startsWith(".") || spec.startsWith("@wolfpack/") || targetOf(spec, file) !== undefined)) return;
        if (doc.allow.some((a) => a.path === file && a.module === spec)) return;
        if (isMocking(node.callee)) context.report({ node, messageId: "mock", data: { spec } });
      },
    };
  },
};

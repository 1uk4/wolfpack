/**
 * The import table: who may not import what. See ../../README.md for the entry format.
 * Every entry is checked by the rule wp/boundaries; its examples are run by `pnpm check:rules`.
 */

/** Test code. Entries for production code put this in `except`. */
const TEST_CODE = ["**/*.{test,spec}.{ts,tsx,mts}", "**/*.integration.test.*", "**/*.{test-helper,test-helpers}.ts", "**/{tests,__tests__,testing}/**"];

const imports = (file, spec) => ({ file, code: `import { x } from "${spec}";\nexport const y = x;\n` });

export default [
  {
    id: "client-mock",
    enforces: "Production code does not import the client's mock.",
    why: "The mock is test infrastructure; shipping code that uses it talks to no hub.",
    replaced: "packages/client/src/mock/no-production-imports.test.ts",
    files: ["packages/**", "apps/**"],
    except: TEST_CODE,
    deny: [{ specifier: /@wolfpack\/client\/mock|client\/src\/mock/ }, { path: "packages/client/src/mock" }],
    allow: [{ path: "packages/client/src/mock/**", reason: "the mock itself" }],
    examples: {
      good: [
        imports("packages/a/src/x.test.ts", "@wolfpack/client/mock"),
        imports("packages/a/src/testing/rig.ts", "@wolfpack/client/mock"),
        imports("packages/client/src/mock/hub.ts", "./mock.js"),
        imports("packages/a/src/x.ts", "@wolfpack/client"),
      ],
      bad: [
        imports("apps/console/src/x.ts", "@wolfpack/client/mock"),
        imports("packages/client/src/index.ts", "./mock/mock.js"),
        imports("packages/memory-extension/x.mjs", "../client/src/mock/mock.js"),
        { file: "packages/a/src/x.ts", code: `import type { X } from "@wolfpack/client/mock";\nexport type Y = X;\n` },
        { file: "packages/a/src/x.ts", code: `export { x } from "@wolfpack/client/mock";\n` },
        { file: "packages/a/src/x.ts", code: `export * from "@wolfpack/client/mock";\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client/mock");\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import(\`@wolfpack/client/mock\`);\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client/mock" + "");\n` },
        { file: "packages/a/src/x.ts", code: `export type X = typeof import("@wolfpack/client/mock");\n` },
        { file: "packages/a/src/x.ts", code: `export const x = require("@wolfpack/client/mock");\n` },
        { file: "packages/a/src/x.mjs", code: `/** @type {import("@wolfpack/client/mock").X} */\nexport const x = 1;\n` },
        { file: "packages/a/src/x.mjs", code: `/** @import { X } from "@wolfpack/client/mock" */\nexport const x = 1;\n` },
        { file: "packages/a/src/x.ts", code: `import x = require("@wolfpack/client/mock");\nexport const y = x;\n` },
      ],
    },
  },
  {
    id: "protocol-testing",
    enforces: "Production code does not import @wolfpack/protocol/testing.",
    why: "The stub hub and contract kit are test infrastructure.",
    replaced: "packages/protocol/src/testing/no-production-imports.test.ts",
    files: ["packages/**", "apps/**"],
    except: TEST_CODE,
    deny: [{ specifier: /protocol\/(src\/|dist\/)?testing(\/|$)/ }, { path: "packages/protocol/src/testing" }],
    allow: [{ path: "packages/protocol/src/testing/**", reason: "the testing kit itself" }],
    examples: {
      good: [imports("packages/a/src/x.test.ts", "@wolfpack/protocol/testing"), imports("packages/protocol/src/x.ts", "./schema/index.js")],
      bad: [
        imports("packages/a/src/x.ts", "@wolfpack/protocol/testing"),
        imports("packages/protocol/src/index.ts", "./testing/index.js"),
        imports("apps/console/src/x.ts", "../../../packages/protocol/src/testing/index.js"),
      ],
    },
  },
  {
    id: "protocol-no-node",
    enforces: "@wolfpack/protocol imports no Node builtin.",
    why: "Protocol is the wire contract only, and browsers load it.",
    replaced: "packages/protocol/src/no-node-imports.test.ts",
    files: ["packages/protocol/src/**"],
    except: ["**/*.{test,spec}.ts"],
    deny: [{ builtin: "node" }],
    allow: [{ path: "packages/protocol/src/testing/**", reason: "test infrastructure; the stub hub server needs node:http" }],
    examples: {
      good: [imports("packages/protocol/src/x.ts", "zod"), imports("packages/protocol/src/testing/stub.ts", "node:http")],
      bad: [
        imports("packages/protocol/src/x.ts", "node:fs"),
        imports("packages/protocol/src/v1/x.ts", "fs/promises"),
        { file: "packages/protocol/src/x.ts", code: `export const x = require("path");\n` },
      ],
    },
  },
];

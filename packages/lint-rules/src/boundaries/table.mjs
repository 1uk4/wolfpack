/**
 * The import table: who may not import what. See ../../README.md for the entry format.
 * Every entry is checked by the rule wp/boundaries; its examples are run by `pnpm check:rules`.
 */

/** Test code. Entries for production code put this in `except`. */
const TEST_CODE = ["**/*.{test,spec}.{ts,tsx,mts}", "**/*.integration.test.*", "**/*.{test-helper,test-helpers}.ts", "**/{tests,__tests__,testing}/**"];

const imports = (file, spec) => ({ file, code: `import { x } from "${spec}";\nexport const y = x;\n` });

/** What only KB delivery code may use, and the packages that export it. */
const DELIVERY = [
  "emitDelta",
  "tryEmitDelta",
  "renderContribution",
  "contributionFileName",
  "readReceipts",
  "checkContributions",
  "postContribution",
  "feedInboxToHub",
  "startHubKb",
];
const DATA_TEST = "apps/console/src/shared/data-layer-guard.test.ts";
const THREAD_TEST = "apps/console/src/systems/thread/guard.test.ts";
/** The console's production source, and what in it is test code. */
const CONSOLE = "apps/console/src/**/*.{ts,tsx}";
const CONSOLE_TESTS = ["apps/console/src/**/*.test.{ts,tsx}", "apps/console/src/**/{testing,__fixtures__}/**"];
/** Where React Query lives: shared/query and every system's data seam. */
const DATA_LAYER = ["apps/console/src/shared/query/**", "apps/console/src/systems/*/{service,hooks}.{ts,tsx}"];
const VIEW = "apps/console/src/systems/a/views/page.tsx";
const SERVICE = "apps/console/src/systems/a/service.ts";

const KB_PACKAGES = ["packages/kb-core", "packages/kb-read", "packages/kb-store", "packages/kb-curate"];
const MEMORY_EXCEPT = ["**/*.{test,spec}.{ts,tsx,mts,mjs,js}", "**/*.d.ts", "packages/memory/src/testing/**"];

const LIBRARIAN = "packages/kb-curate/src/librarian";
const CURATE = `${LIBRARIAN}/x.ts`;
const STORE_BOUNDARY = {
  replaced: `${LIBRARIAN}/boundary.test.ts`,
  files: [`${LIBRARIAN}/**`],
  except: ["**/*.test.ts"],
};
const code = (text) => ({ file: CURATE, code: text });

export default [
  {
    id: "kb-curate-store-surface",
    enforces: "The librarian imports the store only as @wolfpack/kb-store/store: no deeper path and no relative store/ path.",
    why: "Curate reaches knowledge storage only through the store's surface (decision 0008): import from @wolfpack/kb-store/store.",
    ...STORE_BOUNDARY,
    deny: [{ specifier: /^@wolfpack\/kb-store\/store\// }, { specifier: /^\.(.*\/)?store\// }],
    examples: {
      good: [
        imports(CURATE, "@wolfpack/kb-store/store"),
        imports(CURATE, "@wolfpack/kb-store/shared"),
        imports(CURATE, "./store.js"),
        imports("packages/kb-curate/src/librarian/x.test.ts", "@wolfpack/kb-store/store/lock"),
        code(`// import "@wolfpack/kb-store/store/lock"\nexport const x = "@wolfpack/kb-store/store/lock";\n`),
      ],
      bad: [
        imports(CURATE, "@wolfpack/kb-store/store/lock.js"),
        imports("packages/kb-curate/src/librarian/a/b/x.ts", "../../../../../kb-store/src/store/lock.js"),
        imports(CURATE, "./store/index.js"),
        code(`import type { X } from "@wolfpack/kb-store/store/lock";\nexport type Y = X;\n`),
      ],
    },
  },
  {
    id: "kb-curate-literal-import",
    enforces: "The librarian computes no import() or require() at run time.",
    why: "A computed specifier cannot be checked against the store boundary (decision 0008): write the module name out.",
    ...STORE_BOUNDARY,
    deny: [{ computed: true }],
    allow: [{ path: `${LIBRARIAN}/state/embed-onnx.ts`, reason: "loads the optional ONNX runtime by name" }],
    examples: {
      good: [
        code(`export const x = import("zod");\n`),
        code(`export const x = require(\`zod\`);\n`),
        code(`export const x = "import(name)"; // require(name)\n`),
      ],
      bad: [
        code(`export const x = (n: string) => import(n);\n`),
        code(`export const x = (n: string) => require(n);\n`),
        code(`export const x = (n: string) => import("./a/" + n);\n`),
        code(`export const x = (n: string) => import(\`./a/\${n}\`);\n`),
        code(`export const x = (m: NodeJS.Module, n: string) => m.require(n);\n`),
      ],
    },
  },
  {
    id: "kb-curate-fs",
    enforces: "In the librarian, only the listed lane and ops-state files import fs or fs/promises.",
    why: "Knowledge storage belongs to the store (decision 0008): use @wolfpack/kb-store/store; lane and ops-state files are listed here with the paths they touch.",
    ...STORE_BOUNDARY,
    runtimeOnly: true,
    deny: [{ specifier: /^(node:)?fs(\/promises)?$/ }],
    allow: [
      {
        path: `${LIBRARIAN}/intake.ts`,
        reason: "<opsRoot>/inbox/<wolf>/ (incl. _bad, _processed) and the overflow file in the sender inbox: lane state, never <kbBase>/domains",
      },
      {
        path: `${LIBRARIAN}/produce/commit.ts`,
        reason: "<opsRoot>/inbox, _processed and _bad receipts (lane state); the entry write itself lives in store/commit",
      },
      {
        path: `${LIBRARIAN}/state/curator-state.ts`,
        reason:
          "<opsRoot> and <denLocal> ops-state files (sweep state, backoff, drain, progress, embed cache, work-link queue, plans, proposals, failure counters, lane heads and listings); never <kbBase>/domains entries or sections",
      },
      { path: `${LIBRARIAN}/state/embed-onnx.ts`, reason: "the local ONNX model directory (read-only); never <kbBase>" },
      { path: `${LIBRARIAN}/state/flat-fixture.ts`, reason: "a temp KB it builds in tests; never a real KB" },
      { path: `${LIBRARIAN}/state/park.ts`, reason: "<opsRoot>/inbox/<wolf>/ to <opsRoot>/parked/<wolf>/ (lane moves, receipts); never <kbBase>/domains" },
      {
        path: `${LIBRARIAN}/produce/domains.ts`,
        reason:
          "DEBT, to be removed: renders INDEX.md and _digest.json straight to disk; moves behind store once F5 is done with this file and domain-registry.ts",
      },
    ],
    examples: {
      good: [
        imports(`${LIBRARIAN}/intake.ts`, "node:fs"),
        imports(CURATE, "node:path"),
        code(`import type { Stats } from "node:fs";\nexport type Y = Stats;\n`),
        code(`// import "node:fs"\nexport const x = "node:fs";\n`),
      ],
      bad: [
        imports(CURATE, "fs"),
        imports("packages/kb-curate/src/librarian/new/x.ts", "node:fs/promises"),
        code(`import "node:fs";\n`),
        code(`export const x = import(\`fs\`);\n`),
        code(`export const x = require("node:fs");\n`),
        code(`export const x = (m: NodeJS.Module) => m.require("fs");\n`),
      ],
    },
  },
  {
    id: "kb-curate-no-child-process",
    enforces: "The librarian does not import child_process.",
    why: "Git and the knowledge base on disk belong to the store (decision 0008).",
    ...STORE_BOUNDARY,
    runtimeOnly: true,
    deny: [{ specifier: /^(node:)?child_process$/ }],
    examples: {
      good: [code(`import type { ChildProcess } from "node:child_process";\nexport type Y = ChildProcess;\n`)],
      bad: [imports(CURATE, "node:child_process"), code(`export const x = require("child_process");\n`)],
    },
  },
  {
    id: "kb-curate-no-engine-ledger",
    enforces: "The librarian does not import appendLedger from @wolfpack/engine, or take the engine as a whole.",
    why: "The ledger is storage (decision 0008): use appendLedger of @wolfpack/kb-store/store.",
    ...STORE_BOUNDARY,
    runtimeOnly: true,
    deny: [{ imported: { path: "packages/engine", name: "appendLedger" } }],
    examples: {
      good: [code(`import { appendLedger } from "@wolfpack/kb-store/store";\nexport const x = appendLedger;\n`)],
      bad: [
        code(`import { appendLedger as add } from "@wolfpack/engine";\nexport const x = add;\n`),
        code(`import * as engine from "@wolfpack/engine";\nexport const x = engine;\n`),
      ],
    },
  },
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
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client/mock" as string);\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import(<string>"@wolfpack/client/mock");\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client/mock" satisfies string);\n` },
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client/mock"!);\n` },
        { file: "packages/a/src/x.mjs", code: `/**\n * @import { X } from\n *   "@wolfpack/client/mock"\n */\nexport const x = 1;\n` },
        // Written with escapes: the rule reads the decoded specifier.
        { file: "packages/a/src/x.ts", code: `export const x = import("@wolfpack/client\\u002f\\x6dock");\n` },
        imports("packages/client/src/x/y.ts", "../mock"),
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
    id: "gateway-testing",
    enforces: "Production code does not import @wolfpack/gateway/testing.",
    why: "The fake service is test infrastructure.",
    files: ["packages/**", "apps/**"],
    except: [...TEST_CODE, "packages/gateway/src/__fixtures__/**"],
    deny: [{ specifier: /gateway\/(src\/|dist\/)?testing(\/|$)/ }, { path: "packages/gateway/src/testing" }],
    allow: [{ path: "packages/gateway/src/testing/**", reason: "the testing kit itself" }],
    examples: {
      good: [imports("packages/a/src/x.test.ts", "@wolfpack/gateway/testing"), imports("packages/gateway/src/x.ts", "./client.js")],
      bad: [
        imports("packages/a/src/x.ts", "@wolfpack/gateway/testing"),
        imports("packages/gateway/src/index.ts", "./testing/index.js"),
        imports("apps/console/src/x.ts", "../../../packages/gateway/src/testing/index.js"),
      ],
    },
  },
  {
    id: "wolfd-ports-only",
    enforces: "wolfd imports client, memory, workspaces, usage and kb-* at runtime only in adapters/, testing/, bin/ and run.ts.",
    why: "Services reach these packages through ports/; import types only, or add to an adapter.",
    replaced: "packages/wolfd/src/wolfd/ports/ports-only.test.ts",
    files: ["packages/wolfd/src/wolfd/**/*.ts"],
    except: ["**/*.test.ts", "packages/wolfd/src/wolfd/**/{adapters,testing,bin}/**", "packages/wolfd/src/wolfd/run.ts"],
    runtimeOnly: true,
    deny: [{ specifier: /^@wolfpack\/(client|memory|workspaces|usage|kb-core|kb-read|kb-store|kb-curate)(\/|$)/ }],
    examples: {
      good: [
        imports("packages/wolfd/src/wolfd/adapters/x.ts", "@wolfpack/memory"),
        imports("packages/wolfd/src/wolfd/threads/testing/x.ts", "@wolfpack/client"),
        imports("packages/wolfd/src/wolfd/run.ts", "@wolfpack/usage"),
        imports("packages/wolfd/src/wolfd/x.ts", "@wolfpack/protocol"),
        { file: "packages/wolfd/src/wolfd/ports/x.ts", code: `import type { X } from "@wolfpack/memory";\nexport type Y = X;\n` },
        { file: "packages/wolfd/src/wolfd/ports/x.ts", code: `import { type X } from "@wolfpack/memory";\nexport type Y = X;\n` },
        { file: "packages/wolfd/src/wolfd/ports/x.ts", code: `export type { X } from "@wolfpack/memory";\n` },
        { file: "packages/wolfd/src/wolfd/ports/x.ts", code: `export type X = typeof import("@wolfpack/kb-read/graph");\n` },
      ],
      bad: [
        imports("packages/wolfd/src/wolfd/threads/x.ts", "@wolfpack/memory/consolidation"),
        imports("packages/wolfd/src/wolfd/lifecycle/run.ts", "@wolfpack/usage"),
        { file: "packages/wolfd/src/wolfd/x.ts", code: `import { type X, y } from "@wolfpack/client";\nexport const z: X = y;\n` },
        { file: "packages/wolfd/src/wolfd/x.ts", code: `import "@wolfpack/workspaces";\n` },
        { file: "packages/wolfd/src/wolfd/x.ts", code: `export * from "@wolfpack/kb-core";\n` },
        { file: "packages/wolfd/src/wolfd/x.ts", code: `export const x = import("@wolfpack/kb-store");\n` },
        { file: "packages/wolfd/src/wolfd/x.ts", code: `export const x = require("@wolfpack/kb-curate");\n` },
      ],
    },
  },
  {
    id: "workerd-layers",
    enforces: "workerd imports down its layers only: core, router, services, ports, adapters. Ports import no other layer, adapters only ports.",
    why: "A lower layer never imports a higher one; move the shared piece down.",
    replaced: "packages/workerd/src/layers.test.ts",
    files: ["packages/workerd/src/**/*.ts"],
    except: ["**/*.test.ts"],
    deny: [
      {
        layers: {
          root: "packages/workerd/src",
          allowed: {
            core: ["router", "services", "ports", "adapters"],
            router: ["services", "ports", "adapters"],
            services: ["ports", "adapters"],
            ports: [],
            adapters: ["ports"],
          },
        },
      },
    ],
    examples: {
      good: [
        imports("packages/workerd/src/core/x.ts", "../adapters/fs.js"),
        imports("packages/workerd/src/adapters/x.ts", "../ports/fs.js"),
        imports("packages/workerd/src/services/a/x.ts", "../b/y.js"),
        imports("packages/workerd/src/bin/x.ts", "../core/y.js"),
        imports("packages/workerd/src/index.ts", "./core/y.js"),
        imports("packages/workerd/src/ports/x.ts", "../testing/y.js"),
      ],
      bad: [
        imports("packages/workerd/src/router/x.ts", "../core/y.js"),
        imports("packages/workerd/src/services/a/b/x.ts", "../../../router/y.js"),
        imports("packages/workerd/src/ports/x.ts", "../adapters/y.js"),
        imports("packages/workerd/src/adapters/x.ts", "../services"),
        { file: "packages/workerd/src/adapters/x.ts", code: `import type { X } from "../core/y.js";\nexport type Y = X;\n` },
        { file: "packages/workerd/src/ports/x.ts", code: `export const x = import("../services/y.js");\n` },
      ],
    },
  },
  {
    id: "hubd-services-no-disk",
    enforces: "hubd services import neither fs nor writeFileAtomic.",
    why: "Services never touch the disk: read and write through a port (hubd/src/ports). From @wolfpack/memory, import the names you need in braces; writeFileAtomic and taking the whole module (import *, export *, import(), require) are not allowed.",
    replaced: "packages/hubd/src/services/no-direct-fs.test.ts",
    files: ["packages/hubd/src/services/**/*.ts"],
    except: ["**/*.test.ts"],
    deny: [{ specifier: /^(node:)?fs(\/promises)?$/ }, { imported: { path: "packages/memory", name: "writeFileAtomic" } }],
    examples: {
      good: [
        imports("packages/hubd/src/ports/x.ts", "node:fs"),
        imports("packages/hubd/src/services/a/x.ts", "node:path"),
        imports("packages/hubd/src/services/a/x.ts", "@wolfpack/memory"),
        { file: "packages/hubd/src/services/a/x.ts", code: `// written atomically via node:fs (writeFileAtomic)\nexport const x = 1;\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `export type M = typeof import("@wolfpack/memory");\n` },
      ],
      bad: [
        { file: "packages/hubd/src/services/a/x.ts", code: `import { readFileSync } from "node:fs";\nexport const x = readFileSync;\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `import * as fs from "fs/promises";\nexport const x = fs;\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `export { stat } from "node:fs";\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `import "node:fs";\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `export const fs = await import("node:fs");\n` },
        { file: "packages/hubd/src/services/a/x.ts", code: `export const fs = require("fs");\n` },
        {
          file: "packages/hubd/src/services/x.ts",
          code: `import { readText, writeFileAtomic } from "@wolfpack/memory";\nexport const x = [readText, writeFileAtomic];\n`,
        },
        { file: "packages/hubd/src/services/x.ts", code: `import { writeFileAtomic as save } from "@wolfpack/memory";\nexport const x = save;\n` },
        { file: "packages/hubd/src/services/x.ts", code: `export { writeFileAtomic } from "@wolfpack/memory/consolidation";\n` },
        { file: "packages/hubd/src/services/x.ts", code: `import * as memory from "@wolfpack/memory";\nexport const x = memory;\n` },
        { file: "packages/hubd/src/services/x.ts", code: `export * from "@wolfpack/memory";\n` },
        { file: "packages/hubd/src/services/x.ts", code: `export const x = import("@wolfpack/memory");\n` },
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
  {
    id: "memory-no-kb-delivery",
    enforces: "memory imports no KB delivery symbol, and takes no kb-* package as a whole (import *, export *, import(), require).",
    why: "memory files contributions through KbPort and never reaches delivery code (decisions 0080 and 0084).",
    replaced: "packages/memory/src/kb-boundary.test.ts",
    files: ["packages/memory/src/**"],
    except: MEMORY_EXCEPT,
    deny: [
      // The package the kb-* split replaced: nothing resolves it, so it is matched as written.
      { specifier: /^@wolfpack\/kb(\/|$)/ },
      { path: "packages/kb-store/src/client/emit-delta.ts" },
      ...KB_PACKAGES.flatMap((path) => DELIVERY.map((name) => ({ imported: { path, name } }))),
    ],
    examples: {
      good: [
        { file: "packages/memory/src/x.ts", code: `import { contentHash } from "@wolfpack/kb-core";\nexport const x = contentHash;\n` },
        { file: "packages/memory/src/x.test.ts", code: `export * from "@wolfpack/kb-store/client";\n` },
        { file: "packages/memory/src/testing/x.ts", code: `export const x = import("@wolfpack/kb-store/client");\n` },
      ],
      bad: [
        { file: "packages/memory/src/x.ts", code: `import { emitDelta } from "@wolfpack/kb-store/client";\nexport const x = emitDelta;\n` },
        { file: "packages/memory/src/x.ts", code: `import type { readReceipts } from "@wolfpack/kb-read/client";\n` },
        { file: "packages/memory/src/x.ts", code: `export { postContribution as send } from "@wolfpack/kb-curate/hub-kb";\n` },
        { file: "packages/memory/src/x.ts", code: `import { startHubKb } from "@wolfpack/kb-curate/hub-kb";\nexport const x = startHubKb;\n` },
        { file: "packages/memory/src/x.ts", code: `export const x = import("@wolfpack/kb-read/client");\n` },
        { file: "packages/memory/src/x.ts", code: `import * as kb from "@wolfpack/kb-store/client";\nexport const x = kb;\n` },
        { file: "packages/memory/src/x.ts", code: `import "../../kb-store/src/client/emit-delta.js";\n` },
        { file: "packages/memory/src/x.ts", code: `export const x = import("@wolfpack/kb/client");\n` },
      ],
    },
  },
  {
    id: "memory-kb-read",
    enforces: "In memory, only the standalone CLI and the runtime port import @wolfpack/kb-read.",
    why: "@wolfpack/kb-read builds the port; everything else comes from @wolfpack/kb-core.",
    replaced: "packages/memory/src/kb-boundary.test.ts",
    files: ["packages/memory/src/**"],
    except: MEMORY_EXCEPT,
    deny: [{ specifier: /@wolfpack\/kb-read/ }, { path: "packages/kb-read" }],
    allow: [
      { path: "packages/memory/src/cli.ts", reason: "standalone CLI, a host of its own" },
      { path: "packages/memory/src/consolidation/kb-port.ts", reason: "the wolf runtime port" },
    ],
    examples: {
      good: [imports("packages/memory/src/x.ts", "@wolfpack/kb-core"), imports("packages/memory/src/cli.ts", "@wolfpack/kb-read/client")],
      bad: [imports("packages/memory/src/x.ts", "@wolfpack/kb-read/client"), imports("packages/memory/src/x.ts", "../../kb-read/src/client/index.js")],
    },
  },
  {
    id: "console-react-query",
    enforces: "In the console, only shared/query and a system's service and hooks files import React Query.",
    why: "React Query lives in the data layer (decision 0105): take data through a system's hooks.",
    replaced: DATA_TEST,
    files: [CONSOLE],
    except: [...CONSOLE_TESTS, ...DATA_LAYER],
    deny: [{ specifier: /@tanstack\/(react-query|query-persist-client-core)/ }],
    examples: {
      good: [imports("apps/console/src/systems/a/hooks.ts", "@tanstack/react-query"), imports("apps/console/src/shared/query/x.ts", "@tanstack/react-query")],
      bad: [
        imports(VIEW, "@tanstack/react-query"),
        { file: VIEW, code: `export const q = import("@tanstack/query-persist-client-core");\n` },
        { file: VIEW, code: `import type { X } from "@tanstack/react-query";\nexport type Y = X;\n` },
      ],
    },
  },
  {
    id: "console-old-loaders",
    enforces: "Nothing in the console imports the old loaders, use-load and use-action.",
    why: "They are gone: load and write through a system's hooks (decision 0105).",
    replaced: DATA_TEST,
    files: [CONSOLE],
    except: CONSOLE_TESTS,
    deny: [{ specifier: /app\/use-(load|action)(\.[jt]sx?)?$/ }],
    examples: {
      good: [imports(VIEW, "../../../shared/app/app")],
      bad: [imports(VIEW, "../../../shared/app/use-load"), imports("apps/console/src/shared/query/x.ts", "@/src/shared/app/use-action")],
    },
  },
  {
    id: "console-views-no-service",
    enforces: "A console view imports no system's service.",
    why: "Views go through hooks: import the system's hooks file.",
    replaced: DATA_TEST,
    files: ["apps/console/src/systems/*/views/**"],
    except: CONSOLE_TESTS,
    deny: [{ specifier: /^(\.\.\/)+([\w-]+\/)?service(\.[jt]sx?)?$|systems\/[\w-]+\/service(\.[jt]sx?)?$/ }],
    examples: {
      good: [imports(VIEW, "../hooks")],
      bad: [
        imports(VIEW, "../service"),
        imports(VIEW, "../../b/service.js"),
        imports("apps/console/src/systems/a/views/x/y.tsx", "../../service"),
        imports(VIEW, "@/src/systems/a/service"),
        { file: VIEW, code: `export const s = import("../service");\n` },
      ],
    },
  },
  {
    id: "console-service-no-react",
    enforces: "A console system's service imports neither react nor the runtime.",
    why: "A service takes the api as a parameter; React belongs in the hooks file.",
    replaced: DATA_TEST,
    files: ["apps/console/src/systems/*/service.ts"],
    deny: [{ specifier: /^react(-dom)?$/ }, { specifier: /shared\/app\/app$/ }, { path: "apps/console/src/shared/app/app.tsx" }],
    examples: {
      good: [imports("apps/console/src/systems/a/hooks.ts", "react"), imports(SERVICE, "@tanstack/react-query")],
      bad: [imports(SERVICE, "react"), imports(SERVICE, "react-dom"), imports(SERVICE, "../../shared/app/app"), imports(SERVICE, "@/src/shared/app/app.js")],
    },
  },
  {
    id: "console-thread-no-server",
    enforces: "The console's thread system imports nothing from src/server or app/.",
    why: "The thread system talks to the hub through the SDK only (decision 0090).",
    replaced: THREAD_TEST,
    files: ["apps/console/src/systems/thread/**"],
    except: CONSOLE_TESTS,
    deny: [{ specifier: /^(@\/(src\/server|app)|(\.\.\/)+(src\/)?server\/|(\.\.\/)+app\/)/ }],
    examples: {
      good: [imports("apps/console/src/systems/thread/model/x.ts", "../../../shared/app/app")],
      bad: [
        imports("apps/console/src/systems/thread/model/x.ts", "@/src/server/x"),
        imports("apps/console/src/systems/thread/model/x.ts", "../../../server/x"),
        imports("apps/console/src/systems/thread/x.ts", "../../../app/x"),
      ],
    },
  },
  {
    id: "console-lazy-elkjs",
    enforces: "Console code reaches elkjs only through loadElk in settings/model/load-elk.ts.",
    why: "It is 1.4 MB and used by one settings diagram: a direct import puts it back into the first load of every page.",
    files: [CONSOLE],
    except: CONSOLE_TESTS,
    runtimeOnly: true,
    deny: [{ specifier: /^elkjs(\/|$)/ }],
    allow: [{ path: "apps/console/src/systems/settings/model/load-elk.ts", reason: "the one place that loads it, with import() when a diagram is drawn" }],
    examples: {
      good: [
        { file: VIEW, code: `import type { ELK } from "elkjs/lib/elk-api";\nexport type X = ELK;\n` },
        { file: "apps/console/src/systems/settings/model/load-elk.ts", code: `export const x = import("elkjs/lib/elk.bundled.js");\n` },
      ],
      bad: [imports(VIEW, "elkjs/lib/elk.bundled.js"), imports(VIEW, "elkjs"), { file: VIEW, code: `export const x = import("elkjs/lib/elk.bundled.js");\n` }],
    },
  },
  {
    id: "gateway-standalone",
    enforces: "packages/gateway imports no other Wolfpack package.",
    why: "A locked helper process reuses the gateway, so it knows nothing about Wolfpack: take what it needs as a parameter or an interface.",
    files: ["packages/gateway/**"],
    deny: [{ specifier: /^@wolfpack\// }, { specifier: /^\.\.\/\.\.\// }, { computed: true }],
    examples: {
      good: [
        imports("packages/gateway/src/x.ts", "./rules.js"),
        imports("packages/gateway/src/x.ts", "zod"),
        imports("packages/gateway/src/__fixtures__/x.ts", "../client.js"),
      ],
      bad: [
        imports("packages/gateway/src/x.ts", "@wolfpack/protocol"),
        imports("packages/gateway/src/x.test.ts", "@wolfpack/usage"),
        imports("packages/gateway/src/x.ts", "../../usage/src/index.js"),
      ],
    },
  },
  {
    id: "connections-standalone",
    enforces: "packages/connections imports no daemon (wolfd, hubd, workerd, helper), nor the engine or the console.",
    why: "The daemons that hold connections reuse the package: take what it needs from its host as a parameter or an interface.",
    files: ["packages/connections/**"],
    deny: [
      { specifier: /^@wolfpack\/(wolfd|hubd|workerd|helper|engine|console)(\/|$)/ },
      { path: "packages/wolfd" },
      { path: "packages/hubd" },
      { path: "packages/workerd" },
      { path: "packages/helper" },
      { path: "packages/engine" },
      { path: "apps/console" },
      { computed: true },
    ],
    examples: {
      good: [
        imports("packages/connections/src/x.ts", "./connections.js"),
        imports("packages/connections/src/x.ts", "@wolfpack/gateway"),
        imports("packages/connections/src/__fixtures__/x.ts", "../../../gateway/src/oauth/renewal.js"),
      ],
      bad: [
        imports("packages/connections/src/x.ts", "@wolfpack/wolfd"),
        imports("packages/connections/src/x.test.ts", "@wolfpack/engine/extension"),
        imports("packages/connections/src/x.ts", "../../hubd/src/index.js"),
      ],
    },
  },
  {
    id: "connections-ports-only",
    enforces: "packages/connections imports client, memory, workspaces, usage and kb-* for their types only.",
    why: "The host reaches these packages and passes what is needed in through src/ports.ts; import types only.",
    files: ["packages/connections/src/**/*.ts"],
    except: ["**/*.test.ts", "packages/connections/src/**/__fixtures__/**"],
    runtimeOnly: true,
    deny: [{ specifier: /^@wolfpack\/(client|memory|workspaces|usage|kb-core|kb-read|kb-store|kb-curate)(\/|$)/ }],
    examples: {
      good: [
        imports("packages/connections/src/__fixtures__/x.ts", "@wolfpack/client"),
        imports("packages/connections/src/x.test.ts", "@wolfpack/client/runtime"),
        { file: "packages/connections/src/ports.ts", code: `import type { X } from "@wolfpack/client";\nexport type Y = X;\n` },
        { file: "packages/connections/src/ports.ts", code: `export type X = typeof import("@wolfpack/client/runtime");\n` },
      ],
      bad: [
        imports("packages/connections/src/x.ts", "@wolfpack/client"),
        { file: "packages/connections/src/x.ts", code: `export const x = import("@wolfpack/client/runtime");\n` },
      ],
    },
  },
  {
    id: "debug-conditions-throwaway-only",
    enforces: "Only packages/devtools/src/debug/ imports the debug conditions.",
    why: "The conditions slow and break a stack: only the throwaway stack may have them, never a preview or a real pack.",
    files: ["apps/**", "packages/**", "scripts/**", "deploy/**"],
    except: ["packages/devtools/src/debug/**"],
    deny: [{ path: "packages/devtools/src/debug/conditions" }],
    examples: {
      good: [imports("packages/devtools/src/debug/run.mjs", "./conditions/index.mjs"), imports("packages/devtools/src/preview/x.mjs", "../debug/rules.mjs")],
      bad: [
        imports("packages/devtools/src/preview/x.mjs", "../debug/conditions/index.mjs"),
        imports("packages/devtools/src/commands/x.ts", "../debug/conditions/wire.mjs"),
        { file: "packages/devtools/src/preview/x.mjs", code: `export const x = import("../debug/conditions/slow-hub.mjs");\n` },
      ],
    },
  },
];

/**
 * The reserved words: who may write which name or route. Every entry is checked by the rule wp/reserved-text.
 * `pattern` has no g or y flag; `allow` needs a reason; the examples are run by `pnpm check:rules`.
 */
const TESTS = "**/*.{test,spec}.{ts,tsx,mts,mjs,js}";
const at = (file, code) => ({ file, code });
const THIS_TABLE = { path: "packages/lint-rules/src/safety/reserved-text-table.mjs", reason: "this table spells the words" };

const FOCUS = "packages/memory/src/den";
const MEMORY = "packages/memory/src/x.ts";
const ROUTE_USER = "packages/a/src/x.ts";

const DATA_TEST = "apps/console/src/shared/data-layer-guard.test.ts";
const CONSOLE_TESTS = ["apps/console/src/**/*.test.{ts,tsx}", "apps/console/src/**/{testing,__fixtures__}/**"];
const SEAMS = "apps/console/src/systems/*/{service,hooks}.{ts,tsx}";
const HOOKS = "apps/console/src/systems/a/hooks.ts";
const SERVICE = "apps/console/src/systems/a/service.ts";
const VIEW = "apps/console/src/systems/a/views/page.tsx";

const LIBRARIAN = "packages/kb-curate/src/librarian";
const CURATE = `${LIBRARIAN}/x.ts`;
const STORE_BOUNDARY = { replaced: `${LIBRARIAN}/boundary.test.ts`, files: [`${LIBRARIAN}/**`], except: ["**/*.test.ts"] };
const STORE_WHY = "Knowledge storage belongs to the store (decision 0008): write through @wolfpack/kb-store/store.";

export default [
  {
    id: "kb-curate-atomic-write",
    enforces: "In the librarian, only the listed lane and ops-state files name atomicWrite.",
    why: STORE_WHY,
    ...STORE_BOUNDARY,
    pattern: /\batomicWrite\b/,
    allow: [
      { path: `${LIBRARIAN}/produce/commit.ts`, reason: "lane receipts under <opsRoot>" },
      { path: `${LIBRARIAN}/state/curator-state.ts`, reason: "the curator's ops-state files" },
      { path: `${LIBRARIAN}/produce/domains.ts`, reason: "DEBT, to be removed: writes INDEX.md and _digest.json; moves behind store" },
    ],
    examples: {
      good: [at(`${LIBRARIAN}/state/curator-state.ts`, `atomicWrite(f, t);\n`), at(CURATE, `// atomicWrite\natomicWriteLater();\n`)],
      bad: [at(CURATE, `atomicWrite(f, t);\n`), at(`${LIBRARIAN}/new/x.ts`, `engine["atomicWrite"](f, t);\n`)],
    },
  },
  {
    id: "kb-curate-engine-writes",
    enforces: "The librarian names none of the engine's other write helpers.",
    why: STORE_WHY,
    ...STORE_BOUNDARY,
    pattern: /\b(writeModelTable|appendUsageEvent|appendIngestLog|acquireWorkWriterLock)\b/,
    examples: {
      good: [at(CURATE, `appendLedger(r, []);\n`)],
      bad: [
        at(CURATE, `writeModelTable(f, t);\n`),
        at(CURATE, `import { appendUsageEvent } from "@wolfpack/engine";\n`),
        at(CURATE, `export { appendIngestLog } from "@wolfpack/engine";\n`),
        at(CURATE, `engine.acquireWorkWriterLock(f);\n`),
      ],
    },
  },
  {
    id: "kb-curate-no-require-evasion",
    enforces: "The librarian names neither createRequire nor mainModule.",
    why: "They reach fs without an import the store boundary can see (decision 0008).",
    ...STORE_BOUNDARY,
    pattern: /\b(createRequire|mainModule)\b/,
    examples: {
      good: [at(CURATE, `// createRequire, mainModule\ncreateRequired();\n`)],
      bad: [at(CURATE, `import { createRequire } from "node:module";\n`), at(CURATE, `process.mainModule?.require;\n`)],
    },
  },
  {
    id: "kb-curate-no-process-binding",
    enforces: "The librarian does not use process.binding.",
    why: "It reaches fs without an import the store boundary can see (decision 0008).",
    ...STORE_BOUNDARY,
    members: true,
    pattern: /\bprocess\.binding\b/,
    examples: {
      good: [at(CURATE, `thread.binding = "binding"; // process.binding\n`)],
      bad: [
        at(CURATE, `process.binding("fs");\n`),
        at(CURATE, `globalThis.process?.binding("fs");\n`),
        at(CURATE, `process["binding"]("fs");\n`),
        at(CURATE, `export const x = "process.binding";\n`),
      ],
    },
  },
  {
    id: "focus-writers",
    enforces: "Only the focus store and focus-file name the raw focus write functions.",
    why: "The focus store is the only writer of thread focus: write through it (den/focus-store.ts).",
    replaced: "packages/memory/src/den/focus-store-boundary.test.ts",
    files: ["packages/*/src/**", "packages/*-extension/**"],
    except: ["**/*.test.{ts,tsx,mjs,js}", "**/*.d.ts"],
    pattern: /\b(writeFocus|writeFocusOfConversation|unfocusCompleted|unfocusOnGraduation)\b/,
    allow: [THIS_TABLE, { path: `${FOCUS}/focus-file.ts`, reason: "defines them" }, { path: `${FOCUS}/focus-store.ts`, reason: "the one writer" }],
    examples: {
      good: [
        at(`${FOCUS}/focus-store.ts`, `writeFocus(den, id, null);\n`),
        at(MEMORY, `// the store calls writeFocus\nstore.set(id, null);\n`),
        at(MEMORY, `writeFocusLater();\n`),
      ],
      bad: [
        at(MEMORY, `import { writeFocus } from "./den/focus-file.js";\n`),
        at(MEMORY, `export { unfocusCompleted } from "./den/focus-file.js";\n`),
        at("packages/memory-extension/x.ts", `focus.unfocusOnGraduation(den, g);\n`),
        at("packages/wolfd/src/x.ts", `focus["writeFocusOfConversation"](den, 1, null);\n`),
        at("packages/wolfd/src/x.ts", `export function writeFocus() {}\n`),
        at(MEMORY, "export const x = `call writeFocus`;\n"),
      ],
    },
  },
  {
    id: "kb-port-builder",
    enforces: "In memory, only its two standalone CLI entry files name createKbPort.",
    why: "A KbPort is built only by the standalone CLI entry files; library code takes the port it is given.",
    replaced: "packages/memory/src/kb-boundary.test.ts",
    files: ["packages/memory/src/**"],
    except: [TESTS, "**/*.d.ts", "packages/memory/src/testing/**"],
    pattern: /\bcreateKbPort\b/,
    allow: [
      { path: "packages/memory/src/cli.ts", reason: "standalone CLI, a host of its own" },
      { path: "packages/memory/src/consolidation/kb-port.ts", reason: "the wolf runtime port" },
    ],
    examples: {
      good: [at("packages/memory/src/cli.ts", `createKbPort({});\n`), at("packages/memory/src/testing/kb.ts", `createKbPort({});\n`)],
      bad: [at(MEMORY, `createKbPort({});\n`), at(MEMORY, `client["createKbPort"]({});\n`)],
    },
  },
  {
    id: "kb-read-name",
    enforces: "In memory, only its two standalone CLI entry files name @wolfpack/kb-read, in any string.",
    why: "@wolfpack/kb-read builds the port; everything else comes from @wolfpack/kb-core.",
    replaced: "packages/memory/src/kb-boundary.test.ts",
    files: ["packages/memory/src/**"],
    except: [TESTS, "**/*.d.ts", "packages/memory/src/testing/**"],
    pattern: /@wolfpack\/kb-read/,
    allow: [
      { path: "packages/memory/src/cli.ts", reason: "standalone CLI, a host of its own" },
      { path: "packages/memory/src/consolidation/kb-port.ts", reason: "the wolf runtime port" },
    ],
    examples: {
      good: [at(MEMORY, `import "@wolfpack/kb-core";\n`), at("packages/memory/src/cli.ts", `import "@wolfpack/kb-read/client";\n`)],
      bad: [at(MEMORY, `import "@wolfpack/kb-read/client";\n`), at(MEMORY, `export const pkg = "@wolfpack/kb-read";\n`)],
    },
  },
  {
    id: "contributions-route",
    enforces: "Only the route table, the SDK, the hub and the two delivery transports name the route /v1/contributions.",
    why: "Contributions are filed through KbPort.submit; a second sender bypasses delivery (decision 0084).",
    replaced: "packages/memory/src/kb-boundary.test.ts",
    files: ["packages/**", "apps/**"],
    except: [TESTS, "**/*.d.ts"],
    pattern: /\/v1\/contributions(?![/\w-])/,
    allow: [
      THIS_TABLE,
      { path: "packages/hubd/src/**", reason: "the hub's own handler" },
      { path: "packages/client/src/routes/ops.ts", reason: "SDK: defines the call" },
      { path: "packages/protocol/src/v1/outbox.ts", reason: "route table: the outbox item schema" },
      { path: "packages/protocol/src/v1/routes.ts", reason: "route table" },
      { path: "packages/protocol/src/testing/contract/hub-suite.ts", reason: "hub contract suite: states the contract, not a delivery path" },
      { path: "packages/kb-curate/src/hub-kb.ts", reason: "delivery transport for a wolf with no workerd (decision 0084)" },
      { path: "packages/workerd/src/services/outbox.ts", reason: "delivery transport: the machine outbox (decision 0084)" },
    ],
    examples: {
      good: [
        at(ROUTE_USER, `fetch(base + "/v1/contributions/x");\n`),
        at(ROUTE_USER, "fetch(`/v1/contributions/${id}`);\n"),
        at(ROUTE_USER, `// POST /v1/contributions\nexport const x = 1;\n`),
        at("packages/hubd/src/server/x.ts", `export const route = "/v1/contributions";\n`),
      ],
      bad: [
        at(ROUTE_USER, `fetch("/v1/contributions");\n`),
        at("apps/console/x.mjs", "fetch(`${base}/v1/contributions`);\n"),
        at(ROUTE_USER, `export const key = "POST /v1/contributions";\n`),
        at(ROUTE_USER, "fetch(`/v1/contributions?workspace=${w}`);\n"),
      ],
    },
  },
  {
    id: "console-query-names",
    enforces: "In the console, only shared/query and a system's service and hooks files name useQuery, useMutation or queryKey and their relatives.",
    why: "Query calls and keys stay in the data layer (decision 0105): use a system's hooks.",
    replaced: DATA_TEST,
    files: ["apps/console/src/**/*.{ts,tsx}"],
    except: [...CONSOLE_TESTS, "apps/console/src/shared/query/**", SEAMS],
    pattern: /\b(useQuery|useMutation|useInfiniteQuery|useQueryClient|queryKey)\b/,
    examples: {
      good: [at(HOOKS, `useQuery({ queryKey: [] });\n`), at(VIEW, `useQueryState();\n`)],
      bad: [at(VIEW, `useQuery(options);\n`), at(VIEW, `export const o = { queryKey: [] };\n`), at(VIEW, `q["useMutation"]();\n`)],
    },
  },
  {
    id: "console-old-loader-names",
    enforces: "In the console's systems, shell and chat bar, only the data seams name useLoad or useAction.",
    why: "The old loaders are gone: load and write through a system's hooks (decision 0105).",
    replaced: DATA_TEST,
    files: ["apps/console/src/systems/**/*.{ts,tsx}", "apps/console/src/shared/{shell,chat-bar}/**/*.{ts,tsx}"],
    except: [...CONSOLE_TESTS, SEAMS, "apps/console/src/shared/shell/frame-data.ts"],
    pattern: /\b(useLoad|useAction)\b/,
    examples: {
      good: [at(VIEW, `useLoaded();\n`), at("apps/console/src/shared/shell/frame-data.ts", `useLoad();\n`)],
      bad: [at(VIEW, `useLoad(f);\n`), at("apps/console/src/shared/chat-bar/x.ts", `useAction(f);\n`)],
    },
  },
  {
    id: "console-service-no-runtime",
    enforces: "A console system's service does not name useRuntime.",
    why: "A service takes the api as a parameter; the hooks file reads the runtime.",
    replaced: DATA_TEST,
    files: ["apps/console/src/systems/*/service.ts"],
    pattern: /\buseRuntime\b/,
    examples: { good: [at(HOOKS, `useRuntime();\n`)], bad: [at(SERVICE, `useRuntime();\n`)] },
  },
  {
    id: "console-seam-no-route",
    enforces: "A console system's service and hooks files never name the route or location.",
    why: "Two panes mount the same system: take ids as parameters; only views read the route.",
    replaced: DATA_TEST,
    files: [SEAMS],
    pattern: /\blocation\b|\bhashRoute\b|\buseRoute\b|\buseHashQuery\b|\buseHashPath\b|route-seam/,
    examples: {
      good: [at(VIEW, `useRoute();\n`), at(HOOKS, `useThing(id);\n`)],
      bad: [at(HOOKS, `useRoute();\n`), at(SERVICE, `export const h = window.location;\n`), at(HOOKS, `import "../../shared/shell/route-seam";\n`)],
    },
  },
  {
    id: "console-thread-no-api-route",
    enforces: "The console's thread system writes no /api/ route.",
    why: "The thread system talks to the hub through the SDK only (decision 0090).",
    replaced: "apps/console/src/systems/thread/guard.test.ts",
    files: ["apps/console/src/systems/thread/**"],
    except: CONSOLE_TESTS,
    // At the start of a string: a quote or backtick before it in the source, or nothing in a template's text.
    pattern: /(?<![^"'`])\/api\//,
    examples: {
      good: [at("apps/console/src/systems/thread/x.ts", `import "../api/x";\n`)],
      bad: [
        at("apps/console/src/systems/thread/x.ts", `fetch("/api/x");\n`),
        at("apps/console/src/systems/thread/x.ts", "fetch(`/api/${id}`);\n"),
        at("apps/console/src/systems/thread/x.ts", "fetch(`${b}/api/x`);\n"),
      ],
    },
  },
  {
    id: "debug-conditions-path",
    enforces: "Only packages/devtools/src/debug/ writes the path of the debug conditions.",
    why: "A module loaded by a computed path gets past the import table: the conditions stay with the throwaway stack.",
    files: ["apps/**", "packages/**", "scripts/**", "deploy/**"],
    except: ["packages/devtools/src/debug/**", TESTS],
    pattern: /debug\/conditions\b/,
    allow: [THIS_TABLE, { path: "packages/lint-rules/src/boundaries/table.mjs", reason: "the import ban spells the folder" }],
    examples: {
      good: [at("packages/devtools/src/preview/x.mjs", `load("../debug/rules.mjs");\n`)],
      bad: [at("packages/devtools/src/preview/x.mjs", `load(path.resolve(here, "../debug/conditions/index.mjs"));\n`)],
    },
  },
];

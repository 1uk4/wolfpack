import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";

const SYSTEMS = "apps/console/src/systems/";
const VIEW = "apps/console/src/systems/a/views/page.ts";
const at = (code, file = VIEW) => ({ file, code });

const doc = {
  enforces:
    "In the console, only a system's service and hooks files and shell/frame-data.ts reach the runtime client (client.api, useRuntime().client, or destructuring api from client); in systems, nothing else calls api.<group>.<method>() or destructures from api.",
  why: "Data goes through the seam (decision 0105): a view uses its system's hooks.",
  files: ["apps/console/src/systems/**/*.{ts,tsx}", "apps/console/src/shared/{shell,chat-bar}/**/*.{ts,tsx}"],
  except: [
    "apps/console/src/**/*.test.{ts,tsx}",
    "apps/console/src/**/{testing,__fixtures__}/**",
    "apps/console/src/systems/*/{service,hooks}.{ts,tsx}",
    "apps/console/src/shared/shell/frame-data.ts",
  ],
  examples: {
    good: [
      at(`client.api.work.list();`, "apps/console/src/systems/a/hooks.ts"),
      at(`client.api.work.list();`, "apps/console/src/shared/shell/frame-data.ts"),
      at(`api.work.list();`, "apps/console/src/shared/shell/x.ts"),
      at(`const { client } = useRuntime(); export const c = client;`),
      at(`items.api.length;`),
      at(`const { x } = ctx.api; export const y = x;`),
      at(`const { work } = api; export const w = work;`, "apps/console/src/shared/shell/x.ts"),
    ],
    bad: [
      at(`export const a = client.api;`),
      at(`export const a = runtime.client?.api;`),
      at(`export const a = client["api"];`),
      at(`const { api } = client; export const a = api;`),
      at(`export type A = typeof client.api;`),
      at(`export const c = useRuntime().client;`),
      at(`export const c = useRuntime()?.client;`),
      at(`api.work.list();`),
      at(`x.api?.work.list?.();`),
      at(`client.api;`, "apps/console/src/shared/chat-bar/x.ts"),
      at(`export const a = client!.api;`),
      at(`export const a = (client as Client).api;`),
      at(`export const c = useRuntime()!.client;`),
      at(`api!.work.list();`),
      at(`const { work } = api; export const w = work;`),
      at(`const { client: { api } } = useRuntime(); export const a = api;`),
      at(`const { work } = client.api; export const w = work;`),
      at(`const { api } = useRuntime().client; export const a = api;`),
      at(`client.api.work.list();`),
      at(`useRuntime().client.api.work.list();`),
    ],
  },
};
const covers = inScope(doc);

/** The name of a member's property (`a.b`, `a?.b`, `a["b"]`) or of a plain identifier, seen through casts and `!`. */
const nameOf = (wrapped) => {
  const node = unwrap(wrapped);
  if (node?.type === "Identifier") return node.name;
  if (node?.type !== "MemberExpression") return undefined;
  return node.computed ? node.property.value : node.property.name;
};
/** The pattern an object pattern binds `key` to: `b` in `{ key: b }`. */
const boundTo = (pattern, key) => pattern.properties.find((p) => (p.key?.name ?? p.key?.value) === key)?.value;

/** `useRuntime().client`: reported where it is read, so what is taken from it is not reported again. */
const isRuntimeClient = (wrapped) => {
  const node = unwrap(wrapped);
  if (node?.type !== "MemberExpression" || nameOf(node) !== "client") return false;
  const object = unwrap(node.object);
  return object.type === "CallExpression" && nameOf(object.callee) === "useRuntime";
};

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { client: "Only a system's service and hooks (and shell/frame-data.ts) call the SDK client: use a hook." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    const file = repoPathOf(context.filename);
    if (!covers(file)) return {};
    const report = (node) => context.report({ node, messageId: "client" });
    const rules = {
      MemberExpression(node) {
        if (isRuntimeClient(node)) report(node);
        if (nameOf(node) === "api" && nameOf(node.object) === "client" && !isRuntimeClient(node.object)) report(node);
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern") return;
        const nested = boundTo(node.id, "client");
        const fromClient = nameOf(node.init) === "client" && !isRuntimeClient(node.init) && boundTo(node.id, "api");
        const fromNested = nested?.type === "ObjectPattern" && boundTo(nested, "api");
        const init = unwrap(node.init);
        const fromApi = file.startsWith(SYSTEMS) && init?.type === "Identifier" && init.name === "api";
        if (fromClient || fromNested || fromApi) report(node);
      },
      TSQualifiedName(node) {
        if (node.right.name === "api" && (node.left.name ?? node.left.right?.name) === "client") report(node);
      },
    };
    if (file.startsWith(SYSTEMS))
      rules.CallExpression = (node) => {
        const method = unwrap(node.callee);
        const group = unwrap(method.object);
        if (group?.type !== "MemberExpression") return;
        const api = unwrap(group.object);
        // `client.api` is already reported as a member.
        if (nameOf(api) === "api" && !(api.type === "MemberExpression" && nameOf(api.object) === "client")) report(node);
      };
    return rules;
  },
};

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { eventually } from "../../stack/service-e2e/stack.mjs";
import { kinds } from "./index.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../../..");
const HOME_THREAD = "w1/home";

/** Builds every kind at `size` into a running stack, then reads the size each one really reached. */
export async function buildData(stack, size) {
  const { api, wolfd, idle, thread } = stack;
  const usage = await import(pathToFileURL(path.join(ROOT, "packages/usage/dist/index.js")).href);
  const wolfDir = `${stack.dir}/wolves/w1`;
  const ctx = {
    api,
    until: (check, what) => eventually(check, what, 300_000),
    home: () => thread(HOME_THREAD),
    async say(input) {
      await idle(HOME_THREAD);
      const before = (await thread(HOME_THREAD)).messages.length;
      await wolfd("POST", `/v1/threads/${encodeURIComponent(HOME_THREAD)}/submit`, { input, whenBusy: "reject" });
      await eventually(async () => {
        const now = await thread(HOME_THREAD);
        return !now.busy && now.messages.length > before + 1;
      }, "a seeding turn ends", 300_000);
    },
    children: async () => (await wolfd("GET", "/v1/threads?all=1&wolf=w1")).items.filter((t) => t.kind === "subagent"),
    graph: async () => (await api("GET", "/v1/kb/graph?domain=wolfpack&archivedWork=1")).nodes,
    async ledger() {
      const found = fs.readdirSync(wolfDir, { recursive: true }).find((name) => path.basename(String(name)) === "usage-ledger");
      if (!found) throw new Error("the wolf has written no usage ledger");
      const dir = path.join(wolfDir, String(found));
      return { read: () => usage.readLedger(dir), append: (rows) => usage.appendLedger(dir, rows) };
    },
  };
  // Sub-agents need a workspace, which the home thread gets from its focus.
  const item = await api("POST", "/v1/work", { kind: "task", title: "made-up data", domain: "wolfpack", assignee: "w1" });
  await wolfd("PUT", `/v1/threads/${encodeURIComponent(HOME_THREAD)}/focus`, { itemId: item.id });
  const seconds = {};
  for (const kind of kinds) {
    if (!kind.build) continue;
    const from = Date.now();
    await kind.build(ctx, kind.sizes[size]);
    seconds[kind.name] = Math.round((Date.now() - from) / 100) / 10;
    console.log(`made-up data: ${kind.name} built in ${seconds[kind.name]} s`);
  }
  await idle(HOME_THREAD);
  const dataSize = {};
  for (const kind of kinds) dataSize[kind.name] = await kind.read(ctx);
  return { dataSize, seconds };
}

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DAY = 86_400_000;

const ledgerOf = async ({ root, den }) => {
  const usage = await import(pathToFileURL(path.join(root, "packages/usage/dist/index.js")).href);
  const dir = path.join(den, "usage-ledger");
  return { read: () => usage.readLedger(dir), append: (rows) => (fs.mkdirSync(dir, { recursive: true }), usage.appendLedger(dir, rows)) };
};

export const usageRows = {
  name: "usageRows",
  sizes: { "1x": 1000, "10x": 10_000 },
  async seed(ctx, count) {
    const { append } = await ledgerOf(ctx);
    const midnight = Math.floor(ctx.now / DAY) * DAY;
    const rows = Array.from({ length: count }, (_, i) => ({
      id: `engine:w1:made${i}`,
      ts: new Date(midnight - (1 + (i % 30)) * DAY + (i % 1440) * 60_000).toISOString(),
      wolf: "w1",
      source: "engine",
      use: i % 5 ? "main" : "subagent",
      provider: "anthropic",
      billing: "api",
      model: "claude-haiku-5-5",
      input: 100 + (i % 900),
      output: 50 + (i % 300),
      cacheRead: 1000 + (i % 5000),
      cacheWrite: i % 200,
      costUsd: ((i % 100) + 1) / 10_000,
      costSource: "computed",
    }));
    append(rows);
  },
  read: async (ctx) => ({ usageRows: (await ledgerOf(ctx)).read().length }),
};

const DAY = 86_400_000;

// The wolf's own turns already wrote rows; older rows are appended until the ledger holds `count`.
export const usageRows = {
  name: "usageRows",
  sizes: { "1x": 1000, "10x": 10_000 },
  async build({ ledger }, count) {
    const { read, append } = await ledger();
    const midnight = Math.floor(Date.now() / DAY) * DAY;
    const rows = Array.from({ length: Math.max(0, count - read().length) }, (_, i) => ({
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
  read: async ({ ledger }) => (await ledger()).read().length,
};

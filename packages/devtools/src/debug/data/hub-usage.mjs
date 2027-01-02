const DAY = 86_400_000;
const DAYS = 30;
const STEPS = ["chat", "subagent", "observe", "distill"];

export const hubUsage = {
  name: "hubUsage",
  sizes: { "1x": 20, "10x": 200 },
  async build({ api, now }, perDay) {
    for (let d = 1; d <= DAYS; d++) {
      const rows = Array.from({ length: perDay }, (_, i) => ({
        wolf: "w1",
        workspace: "wolfpack",
        step: STEPS[i % STEPS.length],
        item: `work-wolfpack-made${String(i).padStart(5, "0")}`,
        model: "claude-haiku-5-5",
        calls: 1 + ((d + i) % 20),
        input: 1000 + i,
        output: 500 + d,
        cacheRead: 10_000 + i,
        cacheWrite: 100,
        apiUsd: ((i % 100) + 1) / 1000,
        notionalUsd: 0,
        otherUsd: 0,
        unpriced: 0,
      }));
      await api("POST", "/v1/usage", { machine: "e2e-host", day: new Date(now - d * DAY).toISOString().slice(0, 10), rows });
    }
  },
  async read({ api }) {
    let found = 0;
    const days = new Set();
    for (let cursor = ""; cursor !== null; ) {
      const page = await api("GET", `/v1/usage?limit=500${cursor && `&cursor=${cursor}`}`);
      found += page.items.length;
      for (const row of page.items) days.add(row.day);
      cursor = page.next;
    }
    return { hubUsageRows: found, hubUsageDays: days.size };
  },
};

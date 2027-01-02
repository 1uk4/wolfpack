import { words } from "./words.mjs";

export const archivedWork = {
  name: "archivedWork",
  sizes: { "1x": 100, "10x": 1000 },
  async build({ api }, count) {
    for (let from = 0; from < count; from += 50) {
      const bodies = Array.from({ length: Math.min(50, count - from) }, (_, n) => ({
        kind: "task",
        title: `Made-up done task ${from + n + 1}: ${words(from + n, 5)}`,
        domain: "wolfpack",
        assignee: "w1",
      }));
      const { items } = await api("POST", "/v1/work", bodies);
      for (const { id } of items) await api("PATCH", `/v1/work/${id}`, { stage: "archived" });
    }
  },
  async read({ api }) {
    let found = 0;
    for (let cursor = ""; cursor !== null; ) {
      const page = await api("GET", `/v1/work?domain=wolfpack&archived=1&limit=500${cursor && `&cursor=${cursor}`}`);
      found += page.items.filter((item) => item.archived).length;
      cursor = page.next;
    }
    return found;
  },
};

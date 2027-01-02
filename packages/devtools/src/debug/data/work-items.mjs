import { words } from "./words.mjs";

const DOMAINS = ["wolfpack", "spare1", "spare2"];
const domainOf = (i) => DOMAINS[i % 40 < 34 ? 0 : i % 40 < 37 ? 1 : 2];

export const workItems = {
  name: "workItems",
  sizes: { "1x": 300, "10x": 3000 },
  async build({ api }, count) {
    for (const name of DOMAINS.slice(1)) await api("POST", "/v1/workspaces", { name });
    for (let from = 0; from < count; from += 50) {
      const bodies = Array.from({ length: Math.min(50, count - from) }, (_, n) => ({
        kind: "task",
        title: `Made-up task ${from + n + 1}: ${words(from + n, 5)}`,
        domain: domainOf(from + n),
        assignee: "w1",
      }));
      const { items } = await api("POST", "/v1/work", bodies);
      for (const [n, { id }] of items.entries()) if ((from + n) % 3) await api("PATCH", `/v1/work/${id}`, { stage: "archived" });
    }
  },
  async read({ api }) {
    const perDomain = [];
    let archived = 0;
    for (const domain of DOMAINS) {
      let total = 0;
      for (let cursor = ""; cursor !== null; ) {
        const page = await api("GET", `/v1/work?domain=${domain}&archived=1&limit=500${cursor && `&cursor=${cursor}`}`);
        total += page.items.length;
        archived += page.items.filter((item) => item.archived).length;
        cursor = page.next;
      }
      perDomain.push(total);
    }
    return { workItems: perDomain.reduce((a, b) => a + b), archivedWork: archived, largestDomainWork: Math.max(...perDomain) };
  },
};

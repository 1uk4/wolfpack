import { createHash } from "node:crypto";
import { words } from "./words.mjs";

const idOf = (i) => `kb-wolfpack-made${String(i).padStart(3, "0")}`;

export const kbEntries = {
  name: "kbEntries",
  sizes: { "1x": 1000, "10x": 1000 },
  async build({ api }, count) {
    for (let from = 0; from < count; from += 200) {
      const changes = Array.from({ length: Math.min(200, count - from) }, (_, n) => {
        const i = from + n;
        const links = i ? `\n\nSee [[${idOf(i >> 1)}]].` : "";
        const title = `Made-up entry ${i + 1}`;
        const content = `---\nid: ${idOf(i)}\ntitle: "${title}"\ndomain: wolfpack\nsummary: "${words(i, 20)}"\n---\n\n# ${title}\n\n${words(i + 1, 200)}${links}\n`;
        const contentHash = `sha256:${createHash("sha256").update(content).digest("hex")}`;
        return { op: "create", domain: "wolfpack", path: `entries/${idOf(i)}.md`, content, contentHash, prevHash: null };
      });
      await api("POST", "/v1/kb/commits", { changes });
    }
  },
  read: async ({ graph }) => ({ kbEntries: (await graph()).filter((node) => node.kind === "entry" && String(node.id).startsWith("ent:kb-wolfpack-made")).length }),
};

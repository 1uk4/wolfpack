import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { append, turns } from "./conversation.mjs";
import { curve, percentiles } from "./spread.mjs";
import { words } from "./words.mjs";

const KB = 1024;
const ENTRIES = [4, 38, 130, 730, 800];
const TEXT_KB = [20, 179, 497, 4400, 6000];
const HOME = "w1/home";

function plan({ spread, features, subagents, longest, longestKb, big }) {
  const conversation = (i) => {
    if (i >= spread) return { seed: i + 1, entries: 2, bytes: KB };
    const u = (((i * 97) % spread) + 0.5) / spread;
    return { seed: i + 1, entries: Math.round(curve(u, ENTRIES, 3.5)), bytes: curve(u, TEXT_KB, 1.5) * KB };
  };
  return {
    home: { seed: 0, entries: longest, bytes: longestKb * KB, big },
    others: Array.from({ length: features + subagents }, (_, i) => ({ ...conversation(i), feature: i < features })),
  };
}

export const history = {
  name: "history",
  sizes: {
    "1x": { spread: 299, features: 20, subagents: 279, longest: 1600, longestKb: 8 * KB, big: [] },
    "10x": { spread: 299, features: 20, subagents: 4600, longest: 40_000, longestKb: 200 * KB, big: [1, 2, 3, 4] },
  },
  async seed({ root, wolfDir, den, now }, size) {
    const load = (file) => import(pathToFileURL(path.join(root, "packages", file)).href);
    const { openWolfEngine, ENGINE_CONTEXT: ctx } = await load("engine/dist/turn/index.js");
    const kinds = await load("engine/node_modules/@earendil-works/pi-durable/dist/entries.js");
    const { saveThread } = await load("wolfd/dist/wolfd/threads/threads.js");
    const { childThreadStore } = await load("wolfd/dist/wolfd/children/store/child-threads-store.js");
    fs.mkdirSync(den, { recursive: true });
    const engine = await openWolfEngine(path.join(den, "session.sqlite"), { backup: false, cwd: `${wolfDir}/work` });
    const { home, others } = plan(size);
    const write = async (conversation, spec) => {
      await append(engine, { ctx, kinds }, Number(conversation.id), turns(spec, now));
      return String(conversation.id);
    };
    await write(await engine.conversations.root({}), home);
    const parents = [HOME];
    const children = [];
    const at = new Date(now - 3_600_000).toISOString();
    for (const [i, spec] of others.entries()) {
      const conversationId = await write(await engine.conversations.create({}), spec);
      const number = String(i).padStart(5, "0");
      if (spec.feature) {
        const workItemId = `work-wolfpack-made${number}`;
        const id = `w1/feature-${workItemId}`;
        parents.push(id);
        saveThread(den, { id, conversationId, kind: "feature", workItemId, title: `Made-up feature: ${words(i, 4)}` });
      } else
        children.push({
          id: `w1/sub-made${number}`,
          conversationId,
          ownerTaskId: "",
          parentThreadId: parents[i % parents.length],
          agent: "scout",
          name: `made${number}`,
          brief: words(i, 30),
          tier: "fast",
          cwd: `${wolfDir}/work`,
          isolation: "none",
          state: "done",
          startedAt: at,
          runStartedAt: at,
          finishedAt: at,
          tokens: 1000,
          outbox: [],
        });
    }
    childThreadStore(den).save(children);
    await engine.close();
  },
  async read({ den, wolfd }) {
    const db = new DatabaseSync(path.join(den, "session.sqlite"), { readOnly: true });
    const found = new Map();
    const bigs = [];
    for (const row of db.prepare("SELECT * FROM entries").iterate()) {
      const key = row.conversation_id;
      const seen = found.get(key) ?? { entries: 0, bytes: 0 };
      const record = JSON.parse(String(row.record ?? row.data ?? row.value));
      let bytes = 0;
      for (const message of record.model ?? [])
        for (const part of typeof message.content === "string" ? [{ text: message.content }] : (message.content ?? [])) bytes += part.text?.length ?? 0;
      if (bytes >= KB * KB) bigs.push(bytes);
      found.set(key, { entries: seen.entries + 1, bytes: seen.bytes + bytes });
    }
    db.close();
    const all = [...found.values()];
    const full = all.filter((c) => c.entries > 2);
    const listed = (await wolfd("GET", "/v1/threads?all=1&wolf=w1")).items;
    const kb = (bytes) => Math.round(bytes / KB);
    return {
      conversations: all.length,
      threadEntries: all.reduce((sum, c) => sum + c.entries, 0),
      longestThreadEntries: Math.max(...all.map((c) => c.entries)),
      conversationsWithHistory: full.length,
      ...percentiles(
        "entries",
        full.map((c) => c.entries),
      ),
      ...percentiles(
        "textKb",
        full.map((c) => kb(c.bytes)),
      ),
      textKbTotal: kb(all.reduce((sum, c) => sum + c.bytes, 0)),
      entriesOver1Mb: bigs.length,
      featureThreads: listed.filter((t) => t.kind === "feature").length,
      subagents: listed.filter((t) => t.kind === "subagent").length,
    };
  },
};

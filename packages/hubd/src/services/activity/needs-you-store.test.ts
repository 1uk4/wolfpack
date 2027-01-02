import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPushFiles } from "../../ports/push-files.js";
import { createNeedsYouStore } from "./needs-you-store.js";
import { createNeedsYou, type WolfAnswer } from "./needs-you.js";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "hubd-needs-you-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const card = (callId: string, threadId: string, title: string) => ({
  callId,
  threadId,
  raisedAt: "2026-12-01T10:00:00Z",
  card: { tool: "ask", title, fields: [] },
});
const answer = (...cards: unknown[]): WolfAnswer => ({
  cards,
  threads: [
    { id: "home", title: "Home" },
    { id: "sub", title: "Sub", parentThreadId: "home" },
    { id: "idle", title: "Unrelated thread" },
  ],
});

function hub() {
  const store = createNeedsYouStore(createPushFiles(dir), () => {});
  const world: { wolf: WolfAnswer | null | undefined } = { wolf: undefined };
  let t = 1_000_000;
  const ny = createNeedsYou({
    store,
    readWolves: async () => ({
      answers: new Map(world.wolf ? [["a", world.wolf]] : []),
      unavailable: world.wolf === undefined ? ["a"] : [],
      wolves: world.wolf === null ? [] : ["a"],
    }),
    pendingRequests: () => [],
    now: () => t,
  });
  const read = async (wolf: WolfAnswer | null | undefined) => {
    world.wolf = wolf;
    t += 2_000;
    const out = await ny.read({ all: true }, { held: "1" });
    await store.flush();
    return out;
  };
  return { read };
}
const file = () => readFileSync(join(dir, "cards.json"), "utf8");

describe("needs-you store", () => {
  it("lists an offline wolf's cards with their threads after a restart, from an owner-only file", async () => {
    await hub().read(answer(card("c1", "sub", "Pick a name")));
    const out = await hub().read(undefined);
    expect(out.items).toMatchObject([{ key: "card:a:sub:c1", headline: "Pick a name", threadTitle: "Sub", hostThreadId: "home", hostTitle: "Home" }]);
    expect(out.stale).toEqual(["a"]);
    expect(statSync(join(dir, "cards.json")).mode & 0o777).toBe(0o600);
    expect(file()).not.toContain("Unrelated thread");
  });

  it("drops an item, and its text, once the wolf is back without it", async () => {
    await hub().read(answer(card("c1", "home", "Answered question"), card("c2", "home", "Open question")));
    const again = hub();
    await again.read(undefined);
    await again.read(answer(card("c2", "home", "Open question")));
    expect(file()).not.toContain("Answered question");
    expect((await hub().read(undefined)).items.map((i) => i.callId)).toEqual(["c2"]);
  });

  it("drops the items, and their text, of a wolf that left the pack", async () => {
    await hub().read(answer(card("c1", "home", "Secret question")));
    expect((await hub().read(null)).items).toEqual([]);
    expect(file()).not.toContain("Secret question");
    expect((await hub().read(undefined)).items).toEqual([]);
  });

  it.each([
    ["corrupt", "{not json"],
    ["from a newer version", '{"v":2,"wolves":{}}'],
  ])("sets a file that is %s aside and carries on", async (_why, text) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "cards.json"), text);
    expect((await hub().read(undefined)).items).toEqual([]);
    await hub().read(answer(card("c1", "home", "Fresh")));
    expect((await hub().read(undefined)).items.map((i) => i.callId)).toEqual(["c1"]);
    const aside = readdirSync(dir).find((n) => n.startsWith("cards.json.corrupt-"))!;
    expect(readFileSync(join(dir, aside), "utf8")).toBe(text);
  });
});

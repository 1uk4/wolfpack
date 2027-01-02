import { describe, expect, it } from "vitest";
import type { Card } from "@wolfpack/protocol";
import type { ToolContext } from "@wolfpack/engine/extension";
import { registerConversationReader } from "@wolfpack/engine/turn/conversation-reader.js";
import { abandonGate, createSubagentExtension } from "./child-tools.js";

const BRANCH = "feat/kid";
const conflictCard = (tool: string): Card =>
  ({
    tool,
    fields: [
      {
        id: "q1",
        kind: "single",
        label: `Merge conflict merging ${BRANCH} into feat/home: README.md`,
        options: [
          { label: "Abandon branch", value: "abandon" },
          { label: "I'll do it", value: "manual" },
        ],
      },
    ],
  }) as unknown as Card;

/** A gate whose only card lives under `tool` (the raising tool's name) and carries `value` as the owner's answer. */
async function gate(tool: string, value: string) {
  const bridge = { require: () => ({ abandonInfo: async () => ({ branch: BRANCH, unmerged: 2, dirty: 0 }) }) };
  const asked: string[] = [];
  const ctx = {
    conversationId: 1,
    conversation: {
      latestCard: async (names: string | string[], matches: (c: Card, tool: string) => boolean) => {
        asked.push(...[names].flat());
        const card = conflictCard(tool);
        if (![names].flat().includes(tool) || !matches(card, tool)) return undefined;
        return { status: "answered", card, answers: { q1: { value } }, laterResults: [] };
      },
    },
  } as unknown as ToolContext;
  return { result: await abandonGate(bridge as never, "subagent_merge", ctx, "kid"), asked };
}

describe("abandon gate and the conflict card", () => {
  it("a conflict card raised by ask with the owner's abandon lets the abandon through", async () => {
    const { result, asked } = await gate("ask", "abandon");
    expect(result).toEqual({ confirmed: true });
    expect(asked).toContain("ask");
  });

  it("a conflict card raised by ask answered with another choice does not", async () => {
    const { result } = await gate("ask", "manual");
    expect(result).toHaveProperty("held");
  });

  it("a conflict card under a retired tool name (brief, ask_user_question) no longer lets the abandon through", async () => {
    for (const tool of ["brief", "ask_user_question"]) expect((await gate(tool, "abandon")).result).toHaveProperty("held");
  });
});

async function confirmedPassed(unmerged: number, yes: boolean) {
  const passed: unknown[] = [];
  const manager = {
    abandonInfo: async () => ({ branch: BRANCH, unmerged, dirty: 0 }),
    stopByName: async (_c: string, _n: string, _abandon: boolean, confirmed: boolean) => (passed.push(confirmed), { text: "ok" }),
    mergeByName: async (_c: string, _n: string, _action: string, confirmed: boolean) => (passed.push(confirmed), { text: "ok" }),
  };
  const den = `/abandon-gate-den-${unmerged}`;
  const card = { fields: [{ id: "confirm", label: `Abandon ${BRANCH} (2 unmerged commits)?` }] } as unknown as Card;
  const detach = registerConversationReader(den, {
    latestCard: async (_id: number, _tool: string, matches: (c: Card, tool: string) => boolean) =>
      yes && matches(card, "subagent_stop") ? { status: "answered", card, answers: { confirm: { value: true } }, laterResults: [] } : undefined,
    onClose: () => {},
  } as never);
  const [ext] = createSubagentExtension({ require: () => manager } as never, { wolfDen: den, wolfName: "w" });
  const tools = (ext as unknown as { tools: Array<{ name: string; execute(a: unknown, api: unknown, ctx: unknown): Promise<unknown> }> }).tools;
  const run = (name: string, args: object) => tools.find((t) => t.name === name)!.execute(args, { conversationId: 1 }, {});
  await run("subagent_stop", { name: "kid", abandon: true });
  await run("subagent_merge", { name: "kid", action: "abandon" });
  detach();
  return passed;
}

async function over(...cards: Array<{ card: Card; status: string; value?: unknown; later?: string[]; tool?: string }>) {
  const bridge = { require: () => ({ abandonInfo: async () => ({ branch: BRANCH, unmerged: 2, dirty: 0 }) }) };
  const ctx = {
    conversationId: 1,
    conversation: {
      latestCard: async (_names: unknown, matches: (c: Card, tool: string) => boolean) => {
        const hit = cards.find((c) => matches(c.card, c.tool ?? "subagent_stop"));
        if (!hit) return undefined;
        const id = hit.card.fields[0]!.id;
        const laterResults = (hit.later ?? []).map((content) => ({ message: { content } }));
        return { card: hit.card, status: hit.status, answers: { [id]: { value: hit.value } }, laterResults };
      },
    },
  } as unknown as ToolContext;
  const res = await abandonGate(bridge as never, "subagent_stop", ctx, "kid");
  return "held" in res ? (res.held.content![0] as { text: string }).text : res.confirmed;
}
const confirmFor = (label: string) => ({ fields: [{ id: "confirm", label }] }) as unknown as Card;
const current = confirmFor(`Abandon ${BRANCH} (2 unmerged commits)?`);

describe("which card decides an abandon", () => {
  it("a newer card with other counts outranks an old Abandon on the conflict card", async () => {
    const newer = { card: confirmFor(`Abandon ${BRANCH} (1 unmerged commit)?`), status: "answered", value: false };
    expect(await over(newer, { card: conflictCard("ask"), status: "answered", value: "abandon" })).toContain("Asked the user");
  });

  it("a yes survives an 'already asked' result, and is used up by an acted-on one", async () => {
    const yes = { card: current, status: "answered", value: true };
    expect(await over({ ...yes, later: [`The user was already asked whether to abandon ${BRANCH}.`] })).toBe(true);
    expect(await over({ ...yes, later: [`Abandon of ${BRANCH} acted on.\nNot abandoned: held`] })).toContain("Asked the user");
  });

  it("does not take an ask card worded like the confirm card as the owner's yes", async () => {
    expect(await over({ card: current, status: "answered", value: true, tool: "ask" })).toContain("Asked the user");
  });

  it("does not take a card of a branch whose name only starts the same", async () => {
    const other = { card: confirmFor(`Abandon ${BRANCH}b (2 unmerged commits)?`), status: "answered", value: true };
    expect(await over(other)).toContain("Asked the user");
  });
});

describe("what the abandon tools tell the manager", () => {
  it("nothing unmerged, nobody asked: not confirmed", async () => {
    expect(await confirmedPassed(0, false)).toEqual([false, false]);
  });

  it("the owner's yes on the card: confirmed", async () => {
    expect(await confirmedPassed(2, true)).toEqual([true, true]);
  });
});

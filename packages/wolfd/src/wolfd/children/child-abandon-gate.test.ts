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
      latestCard: async (name: string, matches: (c: Card) => boolean) => {
        asked.push(name);
        const card = conflictCard(tool);
        if (name !== tool || !matches(card)) return undefined;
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
    latestCard: async (_id: number, _tool: string, matches: (c: Card) => boolean) =>
      yes && matches(card) ? { status: "answered", card, answers: { confirm: { value: true } }, laterResults: [] } : undefined,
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

describe("what the abandon tools tell the manager", () => {
  it("nothing unmerged, nobody asked: not confirmed", async () => {
    expect(await confirmedPassed(0, false)).toEqual([false, false]);
  });

  it("the owner's yes on the card: confirmed", async () => {
    expect(await confirmedPassed(2, true)).toEqual([true, true]);
  });
});

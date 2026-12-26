/** A thread's prompt follows the inputs it was composed from, also when they moved before or while it was being composed. */
import type { EngineConversation } from "@wolfpack/engine/turn";
import { describe, expect, it } from "vitest";
import { PromptRefresh } from "./prompt-refresh.js";

/** An in-memory conversation configured with `instructions`. */
function conversation(instructions: string) {
  const agent = { cwd: "/w", instructions };
  return {
    agent,
    conv: {
      id: "1",
      watch: async () => ({ snapshot: { agent }, stop: async () => {} }),
      configure: async (next: { instructions: string }) => void Object.assign(agent, next),
    } as unknown as EngineConversation,
  };
}

describe("prompt refresh", () => {
  it("recomposes when the inputs moved after the prompt was composed and before the refresh started", async () => {
    let inputs = "no skills";
    const composedFrom = inputs;
    const desired = { cwd: "/w", instructions: "no skills" };
    inputs = "late skills"; // a slow boot fetch lands here
    const prompts = new PromptRefresh({ key: () => inputs, compose: () => inputs, desired, onChanged: async () => {} }, composedFrom);
    const { agent, conv } = conversation(desired.instructions);
    prompts.mark(conv, composedFrom);
    await prompts.apply(conv);
    expect(agent.instructions).toBe("late skills");
  });

  it("tries again after a compose that failed", async () => {
    let inputs = "old";
    let broken = true;
    const compose = () => {
      if (broken) throw new Error("unreadable");
      return inputs;
    };
    const desired = { cwd: "/w", instructions: "old" };
    const prompts = new PromptRefresh({ key: () => inputs, compose, desired, onChanged: async () => {} }, inputs);
    const { agent, conv } = conversation("old");
    prompts.mark(conv, inputs);
    inputs = "new";
    await expect(prompts.apply(conv)).rejects.toThrow("unreadable");
    broken = false;
    await prompts.apply(conv);
    expect(agent.instructions).toBe("new");
  });
});

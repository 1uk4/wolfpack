import { expect, it } from "vitest";
import { SUB_AGENTS_MAP } from "./sub-agents.js";

it("sub-agents map is a short flow with one sub-agent node offering seven types", () => {
  const sub = SUB_AGENTS_MAP.actors.find((a) => a.id === "sub-agent")!;
  expect(sub.choices!.map((c) => c.id)).toEqual(["investigator", "planner", "researcher", "reviewer", "scout", "visualizer", "worker"]);
  expect(sub.choices!.every((c) => c.tier && c.role && c.tools?.length && c.promptIds?.[0] === `agent.${c.id}`)).toBe(true);
  expect(SUB_AGENTS_MAP.actors).toHaveLength(2);
  expect(SUB_AGENTS_MAP.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
    "t-spawn>parent",
    "parent>spawn",
    "spawn>delivery.subagent-child-instructions",
    "delivery.subagent-child-instructions>sub-agent",
    "sub-agent>thread",
    "sub-agent>delivery.subagent-completed",
    "delivery.subagent-completed>parent",
  ]);
});

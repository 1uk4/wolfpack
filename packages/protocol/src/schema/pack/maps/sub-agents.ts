import type { SystemMap } from "../system-map.js";

const SUB = "packages/wolfd/src/wolfd/subagents.ts";
const RO = ["read", "grep", "find", "ls"];
const T = (id: string, role: string, tier: string, pane: boolean, tools: string[]) => ({ id, label: id, role, tier, pane, tools, promptIds: [`agent.${id}`] });

/** Choice ids are the type names; each profile prompt is agent.<name> (packages/agents/agents/<name>.md). */
export const SUB_AGENTS_MAP: SystemMap = {
  id: "sub-agents",
  title: "Sub-agents",
  summary:
    "A home or feature thread spawns one of seven helper types; the child works in its own thread with its profile prompt and returns its answer to the parent as a message. Depth is 1: a child cannot spawn.",
  triggers: [{ id: "t-spawn", kind: "event", label: "Parent calls the subagent tool", description: "spawn", codeRef: `${SUB}:446`, row: 0 }],
  actors: [
    { id: "parent", kind: "wolf", label: "Parent thread", codeRef: `${SUB}:446` },
    {
      id: "sub-agent",
      kind: "sub-agent",
      label: "Sub-agent",
      codeRef: "packages/agents/agents",
      choices: [
        T("investigator", "Finds the cause of a problem", "smart", false, [...RO, "guarded_bash"]),
        T("planner", "Plans a change", "smart", false, RO),
        T("researcher", "Looks things up", "smart", false, ["read", "guarded_bash"]),
        T("reviewer", "Reviews a change", "smart", false, [...RO, "guarded_bash"]),
        T("scout", "Quick look around the code", "fast", false, [...RO, "guarded_bash"]),
        T("visualizer", "Builds visuals", "smart", false, ["read", "write", "edit", "grep", "find", "ls"]),
        T("worker", "Implements a change", "smart", true, ["everything"]),
      ],
    },
  ],
  modelCalls: [],
  codeSteps: [
    { id: "delivery.subagent-completed", label: "Delivery: Sub-agent completed", codeRef: SUB },
    { id: "spawn", label: "Spawn (checks depth, caps, queue)", codeRef: `${SUB}:446` },
    { id: "delivery.subagent-child-instructions", label: "Instructions every helper gets", codeRef: "packages/prompts/src/delivery-text.ts" },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Child thread", codeRef: "packages/wolfd/src/wolfd/children/store/subagent-store.ts" }],
  edges: [
    { from: "t-spawn", to: "parent", label: "triggers", crosses: "the subagent tool call" },
    { from: "parent", to: "spawn", label: "sends", crosses: "agent name and brief" },
    { from: "spawn", to: "delivery.subagent-child-instructions", label: "sends", crosses: "agent name and folder" },
    { from: "delivery.subagent-child-instructions", to: "sub-agent", label: "sends", crosses: "brief, profile and child rules" },
    { from: "sub-agent", to: "thread", label: "writes", crosses: "child turns" },
    { from: "sub-agent", to: "delivery.subagent-completed", label: "returns", crosses: "final answer" },
    { from: "delivery.subagent-completed", to: "parent", label: "returns", crosses: "Sub-agent completed message" },
  ],
  verifiedAgainst: "05ed98d4a",
};

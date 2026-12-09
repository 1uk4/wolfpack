import type { SystemMap } from "@wolfpack/protocol";

const TYPES = ["investigator", "planner", "researcher", "reviewer", "scout", "visualizer", "worker"] as const;
const SUB = "packages/harness/src/wolfd/subagents.ts";

/** Actor ids are the editable profile prompt ids (agent.<name>); each profile is packages/agents/agents/<name>.md. */
export const SUB_AGENTS_MAP: SystemMap = {
  id: "sub-agents",
  title: "Sub-agents",
  summary: "A home or feature thread spawns one of seven helper types; the child works in its own thread with its profile prompt and returns its answer to the parent as a steer message. Depth is 1: a child cannot spawn.",
  trigger: { kind: "event", description: "The parent calls the subagent tool", codeRef: `${SUB}:446` },
  actors: [
    { id: "parent", kind: "wolf", label: "Parent thread", codeRef: `${SUB}:446` },
    ...TYPES.map((n) => ({ id: `agent.${n}`, kind: "sub-agent" as const, label: n, codeRef: `packages/agents/agents/${n}.md` })),
  ],
  modelCalls: [],
  codeSteps: [
    { id: "spawn", label: "Spawn (checks depth, workspace, caps; queues past the caps)", codeRef: `${SUB}:446` },
    { id: "steer", label: "Steer or resume a child", codeRef: `${SUB}:609` },
    { id: "delivery.subagent-completed", label: "Deliver the result to the parent", codeRef: SUB },
    { id: "delivery.subagent-child-instructions", label: "Child instructions added to the brief", codeRef: SUB },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Child thread", codeRef: "packages/harness/src/wolfd/subagent-store.ts" }],
  edges: [
    { from: "parent", to: "spawn", label: "triggers", crosses: "agent name and brief" },
    { from: "spawn", to: "delivery.subagent-child-instructions", label: "sends", crosses: "child rules" },
    ...TYPES.map((n) => ({ from: "spawn", to: `agent.${n}`, label: "sends" as const, crosses: "brief and profile" })),
    { from: "agent.worker", to: "thread", label: "writes", crosses: "child turns" },
    { from: "parent", to: "steer", label: "sends", crosses: "follow-up message" },
    { from: "agent.worker", to: "delivery.subagent-completed", label: "returns", crosses: "final answer" },
    { from: "delivery.subagent-completed", to: "parent", label: "returns", crosses: "steer message" },
  ],
  verifiedAgainst: "05ed98d4a",
};

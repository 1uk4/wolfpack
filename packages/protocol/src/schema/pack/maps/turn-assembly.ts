import type { SystemMap } from "../system-map.js";

const CTX = "packages/wolfd/src/wolfd/context/context.ts";
const step = (id: string, label: string, codeRef: string) => ({ id, label, codeRef });

/** The system prompt blocks in the order composeProjectContext adds them, then the per-request sections. */
export const TURN_ASSEMBLY_MAP: SystemMap = {
  id: "turn-assembly",
  title: "Turn assembly",
  layout: "stack",
  summary:
    "Start-up blocks (header, identity, orchestrator, workspace instructions, AGENTS.md, CLAUDE.md, skills, structured output, ending a turn) then the per-request sections (memory, KB access, tasks). Only the focus classifier appears as a model call here; the main reply is not one of these steps.",
  triggers: [{ id: "t-message", kind: "owner-action", label: "The owner sends a message", description: "any thread", codeRef: CTX }],
  actors: [{ id: "wolf", kind: "wolf", label: "Wolf thread" }],
  modelCalls: [
    {
      id: "focus-classify",
      label: "Focus classifier",
      step: "classify",
      tier: "fast",
      promptIds: [],
      codeRef: "packages/wolfd/src/wolfd/focus/classifier-model.ts:59",
    },
  ],
  codeSteps: [
    step("system.header", "Header (name, domains, workspace)", `${CTX}:227`),
    step("system.identity", "Identity", `${CTX}:228`),
    step("system.orchestrator", "Orchestrator rules and roster", `${CTX}:232`),
    step("system.workspace-instructions", "Workspace instructions", `${CTX}:234`),
    step("system.agents-md", "Project AGENTS.md", `${CTX}:235`),
    step("system.claude-md", "Project CLAUDE.md", `${CTX}:236`),
    step("system.skills", "Skills index", `${CTX}:239`),
    step("system.structured-output", "Structured output guidance", `${CTX}:242`),
    step("system.ending-turn", "Ending a turn", `${CTX}:243`),
    step("request.wolf_memory", "Den memory context", "packages/memory/src/prompt-context.ts:29"),
    step("request.kb_access", "KB access", "packages/memory/src/prompt-context.ts:113"),
    step("request.task_tools", "Task tools", "packages/memory-extension/unified-tasks.ts:1098"),
    step("request.active_task", "Active task", "packages/memory-extension/unified-tasks.ts:1143"),
  ],
  stores: [{ id: "thread", kind: "thread", label: "Thread history" }],
  edges: [
    { from: "t-message", to: "wolf", label: "triggers", crosses: "owner message" },
    { from: "wolf", to: "focus-classify", label: "sends", crosses: "owner message" },
    { from: "wolf", to: "system.header", label: "triggers", crosses: "start of block assembly" },
    { from: "system.header", to: "system.identity", label: "sends", crosses: "next block" },
    { from: "system.identity", to: "system.orchestrator", label: "sends", crosses: "next block" },
    { from: "system.orchestrator", to: "system.workspace-instructions", label: "sends", crosses: "next block" },
    { from: "system.workspace-instructions", to: "system.agents-md", label: "sends", crosses: "next block" },
    { from: "system.agents-md", to: "system.claude-md", label: "sends", crosses: "next block" },
    { from: "system.claude-md", to: "system.skills", label: "sends", crosses: "next block" },
    { from: "system.skills", to: "system.structured-output", label: "sends", crosses: "next block" },
    { from: "system.structured-output", to: "system.ending-turn", label: "sends", crosses: "next block" },
    { from: "system.ending-turn", to: "request.wolf_memory", label: "sends", crosses: "per-request sections follow" },
    { from: "request.wolf_memory", to: "request.kb_access", label: "sends", crosses: "next section" },
    { from: "request.kb_access", to: "request.task_tools", label: "sends", crosses: "next section" },
    { from: "request.task_tools", to: "request.active_task", label: "sends", crosses: "next section" },
    { from: "thread", to: "wolf", label: "reads", crosses: "history" },
  ],
  verifiedAgainst: "05ed98d4a",
};

/** What a spawn decides before it runs: the tool set a child gets and the name of a feature workspace. */
import { parseCommaList, type AgentDefinition } from "@wolfpack/agents";
import type { ThreadRuntime } from "../threads/thread.js";
import type { SavedThread } from "../threads/threads.js";
import { slugify } from "./child-text.js";

/** The tools every spawn tool set shares; a child never gets them. */
const SPAWN_TOOLS = [
  "subagent",
  "subagent_message",
  "subagents_list",
  "subagent_stop",
  "subagent_merge",
  "thread_open",
  "threads_list",
  "thread_review",
  "thread_message",
  "report_home",
  "message_wolf",
] as const;
/** What a child always gets: the way to ask its parent a question. */
const CHILD_ALWAYS_TOOLS = ["ask"];
/** A profile without `tools:` gets the coding tools. */
const DEFAULT_PROFILE_TOOLS = ["read", "write", "edit", "bash"];

/** The profile's tools that this runtime has (`registered`), plus ask; never the spawn tools. */
export function childTools(def: AgentDefinition, registeredTools: string[]): { tools: string[]; missing: string[] } {
  const registered = new Set(registeredTools);
  const wanted = parseCommaList(def.tools) ?? DEFAULT_PROFILE_TOOLS;
  const spawn = new Set<string>(SPAWN_TOOLS);
  const tools: string[] = [];
  const missing: string[] = [];
  for (const t of [...wanted, ...CHILD_ALWAYS_TOOLS]) {
    if (spawn.has(t) || tools.includes(t)) continue;
    if (registered.has(t)) tools.push(t);
    else if (!CHILD_ALWAYS_TOOLS.includes(t)) missing.push(t);
  }
  return { tools: tools.sort(), missing };
}

/** `<last 7 of the work id>-<title, 30 chars>`: stable, readable, and never a bare title that could adopt someone's own branch. */
export function featureSlug(parent: Pick<ThreadRuntime, "summary">, saved: SavedThread | undefined): string {
  const id = (saved?.workItemId ?? parent.summary.boundWorkItem ?? parent.summary.id).split("-").pop() ?? "";
  const tail = id.replace(/[^A-Za-z0-9]/g, "").slice(-7);
  const title = slugify(parent.summary.title ?? "", 30);
  return title && title !== "x" ? `${tail}-${title}` : tail;
}

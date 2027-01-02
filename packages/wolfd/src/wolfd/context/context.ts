/**
 * Project context for a wolf process: the system instructions its home conversation starts with.
 *
 * Rules (v1, deliberately simple):
 * - AGENTS.md and CLAUDE.md: walk up from the workspace cwd to the home directory (inclusive); the NEAREST file of
 *   each name wins, files further up are not merged. If cwd is outside home the walk goes to the filesystem root.
 * - Skills: every `<den>/skills/<dir>/SKILL.md`, then the pack-wide ones cached under `<den>/cache/pack-skills` that the
 *   wolf's own do not override (same id or name). Only name + description (frontmatter `name:` / `description:`, name
 *   defaulting to the directory) plus the file path go into the prompt; the model reads the body on demand with its
 *   read tool. Skills without a readable SKILL.md are skipped, and typed-only ones (`disable-model-invocation: true`) are not listed.
 * - Identity: wolf.yaml `identity:` (else `<wolf-home>/agent/AGENTS.md`) is loaded first, labelled with its path; a
 *   missing file is skipped (debug log). The walk's AGENTS.md follows, unless it is the same file.
 * - Orchestrator rules + roster (the same text the terminal pi extension injects) follow the identity. Home and
 *   feature threads get both; subagent threads use their own profile instructions and never come through here.
 * - Workspace instructions (0119): a hub doc (`workspace`) replaces the workspace-root AGENTS.md; nested AGENTS.md between
 *   cwd and the root still load (outermost first). Hub source without a doc loads no root AGENTS.md and warns.
 * - Composed at process start and again when the hub doc or the skills index changes (wolfd checks at turn start and
 *   reconfigures for the next turn); other file edits still take effect on the next wolfd start.
 * - No .pi/ project config or NOTES.md.
 */
import { workspaceRulesSection, type PromptBlock } from "@wolfpack/prompts";
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { discoverAgents, formatRosterLines, orchestratorRules } from "@wolfpack/agents";
import type { PromptSection } from "@wolfpack/engine";
import { isTypedOnlySkill, parseSkillFrontmatter } from "@wolfpack/protocol";
import { hub as hubPort } from "../adapters/hub.js";
const { packStateDir } = hubPort();

export interface ProjectContextInput {
  name: string;
  domains?: readonly string[];
  /** Workspace cwd the walk starts from. */
  cwd: string;
  /** Wolf den; skills are read from `<den>/skills`. */
  den: string;
  /** Upper bound of the walk. Default: os.homedir(). */
  home?: string;
  /** wolf.yaml `prompts.structuredOutput`: a string replaces the default guidance; `false` or an empty/whitespace string removes it. */
  structuredOutput?: PromptSection;
  /** wolf.yaml `identity:` (absolute). Default: `<wolfHome>/agent/AGENTS.md`. */
  identityFile?: string;
  /** The wolf's home (holds wolf.yaml and agent/); also where the roster's global agents live. Omit to skip identity and orchestrator sections. */
  wolfHome?: string;
  /** The thread's workspace (0119). A hub instructions doc replaces the workspace-root AGENTS.md; nested ones still load. */
  workspace?: {
    id: string;
    /** Workspace root: the AGENTS.md here is the one the hub doc replaces. Default: `cwd`. */
    root?: string;
    instructions?: { text: string; revision: number };
    rules?: string | null;
    rulesFrom?: { id: string; stale?: boolean };
    /** "hub": instructions live on the hub, never the repo's root AGENTS.md. "repo": a git workspace may fall back to repo files. */
    source: "hub" | "repo";
    stale?: boolean;
  };
  log?: (line: string) => void;
}

/**
 * Default "Structured output" section: when to emit show_decision / show_graph / show_checklist. Overridable per wolf
 * (wolf.yaml `prompts.structuredOutput`); a settings UI would read/write that field (with versioning/reset on top).
 */
export const DEFAULT_STRUCTURED_OUTPUT_GUIDANCE = `Besides prose you can show the user live structured objects; prose stays the primary channel.
- show_graph: a plan with dependencies or branching (3+ steps with ordering); revise statuses as work progresses.
- show_checklist: a linear to-do you tick off in place. Don't emit both a graph and a checklist for the same plan.
- show_decision: records a choice you have made (options, the chosen one, the rationale). To ask the owner an open question or get a decision, use the ask tool instead.
- show_view: open a work item or KB entry in the owner's viewer; revise by objectId; pinned pins it as a chip.
- Revise an object by reusing its objectId and resending it in full.
- Checklists, decisions and graphs pin automatically (the newest of each type shows at the top of the chat). Pass pinned: false on the show tool to keep one out, or use the pin tool ({objectId, pinned}) to pin or unpin an object later. Omitting pinned keeps the current pin state.
- show_view items (work items, KB entries, frames) pin only when asked. Do not pin frames: they show at the bottom of the thread. Pin one only if the owner asks.
- The bound task shows as a chip in the pinned strip. Hide it to make room with pin({objectId: "task", pinned: false}) and show it again with pinned: true; this never changes the binding.
- An explicit pin (the pin tool, or pinned: true on a show tool) brings back something the owner dismissed, so use it sparingly.
- No objects for trivial answers or one-step tasks.`;

/** The "Ending a turn" section: a normal message for the big picture, then `ask` for the decision. */
const ENDING_TURN_GUIDANCE = `When the owner has to make a decision, supply an answer or confirm something, do two things in order.
1. Write a normal message first. It carries the big picture: where things stand, what you found or did, and why a decision is needed.
2. Then call ask. Lay out the trade-off first, then the choice: each question's context states what is at stake, and every option states what picking it costs or implies. Keep each question small, with its own context, and put one question on each page, because the owner sees one question at a time.
- ask ends your turn. Make no further tool calls after it. The owner fills in the pages at their own pace and submits once; their answers open your next turn.
- Ask only when you cannot proceed without the owner. Ordinary conversation stays plain chat: thinking out loud, status updates, small clarifications, and anything you can decide yourself and say so.
- Don't ask what you can find out by looking, and don't repeat a question the owner already answered.
- A finished result with nothing to decide is a normal message, not an ask.
- Closing message: when no tool call is left, every turn ends with a message to the owner: what you did or found and what is pending. After fire-and-forget tool results (a subagent launched or resumed, a note saved) say what started and what to expect. Never end on an empty acknowledgement such as "No response requested".
- Notices: a line starting "Context update:" or "Task update:" before the owner's text says that den topics, the KB outline or the bound task changed since this conversation started. Re-read what it names (topic files, the domain _digest.json, task_query {current: true}) when it matters.`;

export interface FoundFile {
  path: string;
  text: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
  /** Left out of the index; only `/<skill>` loads it. */
  typedOnly?: true;
}

export interface ProjectContext {
  /** The wolf's identity file, when one was found. */
  identity?: FoundFile;
  agents?: FoundFile;
  claude?: FoundFile;
  skills: SkillSummary[];
  /** The composed instructions text. */
  instructions: string;
  /** The same text, block by block with each block's source; `blocks.map(b => b.text).join("\n\n") === instructions`. */
  blocks: PromptBlock[];
}

/** Nearest `file` walking up from `from` to `home` (inclusive). */
export function findUp(file: string, from: string, home: string = homedir()): FoundFile | undefined {
  const top = resolve(home);
  let dir = resolve(from);
  for (;;) {
    const path = join(dir, file);
    try {
      return { path, text: readFileSync(path, "utf8") };
    } catch {
      // not here; keep walking
    }
    const parent = dirname(dir);
    if (dir === top || parent === dir) return undefined;
    dir = parent;
  }
}

/** The text of a regular file (through a link), else it throws: opening a FIFO or a device would block the event loop. */
export function readRegularFile(path: string): string {
  // Checked and read on one descriptor, so the file cannot be swapped in between; O_NONBLOCK: opening a FIFO returns at once.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Where the hub's pack-wide skills are cached for `den`, as real SKILL.md files. */
export const packSkillsCacheDir = (den: string): string => join(den, "cache", "pack-skills");

export interface EffectiveSkill extends SkillSummary {
  /** The folder name. */
  id: string;
  source: "wolf" | "pack";
}

/**
 * The skills a wolf has: its own, then the pack's. An own skill hides a pack skill whose id or name it shares; of two
 * pack skills with one name the first id is kept. A symlinked own folder is not loaded, so it hides nothing.
 */
export function effectiveSkills(den: string): EffectiveSkill[] {
  const tag = (skills: SkillSummary[], source: EffectiveSkill["source"]) => skills.map((s) => ({ ...s, id: basename(dirname(s.path)), source }));
  const own = tag(loadSkills(den), "wolf");
  const taken = new Set(own.flatMap((s) => [s.id, s.name]));
  const names = new Set<string>();
  const pack = tag(loadSkillsIn(packSkillsCacheDir(den)), "pack").filter((s) => {
    if (taken.has(s.id) || taken.has(s.name) || names.has(s.name)) return false;
    names.add(s.name);
    return true;
  });
  return [...own, ...pack];
}

/** The skills the prompt's index names: the effective ones minus the typed-only. */
export function listedSkills(den: string): SkillSummary[] {
  return effectiveSkills(den)
    .filter((s) => !s.typedOnly)
    .map(({ name, description, path }) => ({ name, description, path }));
}

export function loadSkills(den: string): SkillSummary[] {
  return loadSkillsIn(join(den, "skills"));
}

function loadSkillsIn(root: string): SkillSummary[] {
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
  const skills: SkillSummary[] = [];
  for (const d of dirs) {
    const path = join(root, d, "SKILL.md");
    try {
      const text = readRegularFile(path);
      const fm = parseSkillFrontmatter(text);
      skills.push({ name: fm.name || d, description: fm.description ?? "", path, ...(isTypedOnlySkill(text) ? { typedOnly: true as const } : {}) });
    } catch {
      // no SKILL.md
    }
  }
  return skills;
}

/** Ops reference path for investigator briefs: $WOLFPACK_OPS_REF, then ~/.wolfpack/ops.md (named even when absent). */
function opsRef(): string {
  const fallback = join(packStateDir(), "ops.md");
  const env = process.env.WOLFPACK_OPS_REF;
  return env && existsSync(env) ? env : fallback;
}

function loadIdentity(input: ProjectContextInput): FoundFile | undefined {
  if (!input.wolfHome) return undefined;
  const path = input.identityFile ?? join(input.wolfHome, "agent", "AGENTS.md");
  try {
    return { path, text: readFileSync(path, "utf8") };
  } catch {
    input.log?.(`debug: identity file ${path} not readable; skipped`);
    return undefined;
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/** Every AGENTS.md from `cwd` up to `root` (inclusive), nearest first, minus the root one when `dropRoot`. Falls back to the nearest-only walk when cwd is outside root. */
function agentsFiles(input: ProjectContextInput, dropRoot: boolean): FoundFile[] {
  const root = resolve(input.workspace?.root ?? input.cwd);
  const files: FoundFile[] = [];
  let dir = resolve(input.cwd);
  for (;;) {
    const isRoot = dir === root;
    if (!(isRoot && dropRoot)) {
      try {
        files.push({ path: join(dir, "AGENTS.md"), text: readFileSync(join(dir, "AGENTS.md"), "utf8") });
      } catch {
        // not here
      }
    }
    const parent = dirname(dir);
    if (isRoot || parent === dir) return files;
    dir = parent;
  }
}

export function composeProjectContext(input: ProjectContextInput): ProjectContext {
  const identity = loadIdentity(input);
  const ws = input.workspace;
  const hubOwns = !!ws && (ws.source === "hub" || !!ws.instructions);
  if (ws?.source === "hub" && !ws.instructions)
    input.log?.(`warn: workspace ${ws.id}: instructions source is the hub but no instructions doc is available; the repo AGENTS.md is not loaded`);
  const rootDir = resolve(ws?.root ?? input.cwd);
  const inside = ws ? resolve(input.cwd) === rootDir || resolve(input.cwd).startsWith(rootDir === "/" ? "/" : rootDir + "/") : false;
  const walked: FoundFile[] =
    ws && inside
      ? agentsFiles(input, hubOwns)
      : (() => {
          const f = findUp("AGENTS.md", input.cwd, input.home);
          return f ? [f] : [];
        })();
  const kept = walked.filter((f) => !(identity && sameFile(f.path, identity.path)));
  const agents = kept[0];
  const claude = findUp("CLAUDE.md", input.cwd, input.home);
  const skills = listedSkills(input.den);

  const blocks: PromptBlock[] = [];
  const add = (id: string, label: string, source: string, text: string) => blocks.push({ id, label, source, text });
  const domains = input.domains?.length ? ` Domains: ${input.domains.join(", ")}.` : "";
  add(
    "header",
    "Header (name, domains, workspace)",
    "packages/wolfd/src/wolfd/context/context.ts",
    `You are ${input.name}, a wolf in the wolfpack.${domains} Your workspace is ${input.cwd}.`,
  );
  if (identity) add("identity", "Identity", identity.path, `# Identity (${identity.path})\n\n${identity.text.trim()}`);
  if (input.wolfHome) {
    const roster = formatRosterLines(discoverAgents({ cwd: input.cwd, agentDir: join(input.wolfHome, "agent") }));
    const rules = orchestratorRules({ opsRef: opsRef(), surface: "wolfd", wolfHome: input.wolfHome });
    add(
      "orchestrator",
      "Orchestrator rules and subagent roster",
      "packages/agents/prompts/orchestrator-rules.md (override: <wolf-home>/agent/prompts/orchestrator-rules.md); roster from <wolf-home>/agent/agents",
      `# Orchestrator rules\n\n${rules}\n\nSubagent roster:\n${roster.length ? roster.join("\n") : "No subagent definitions found."}`,
    );
  }
  if (ws?.instructions)
    add(
      "workspace-instructions",
      "Workspace instructions",
      `hub: workspace ${ws.id} instructions r${ws.instructions.revision}${ws.stale ? " (cached, hub unreachable)" : ""}`,
      `# Workspace instructions (${ws.id}, r${ws.instructions.revision})\n\n${ws.instructions.text.trim()}`,
    );
  for (const f of kept.reverse()) add("agents-md", "Project AGENTS.md", f.path, `# AGENTS.md (${f.path})\n\n${f.text.trim()}`);
  if (claude) add("claude-md", "Project CLAUDE.md", claude.path, `# CLAUDE.md (${claude.path})\n\n${claude.text.trim()}`);
  if (ws && ws.rules !== undefined) {
    const from = ws.rulesFrom ?? ws;
    add(
      "workspace-rules",
      "Workspace rules",
      `hub: workspace ${from.id} rules${ws.rules === null ? " (unreadable)" : from.stale ? " (cached, hub unreachable)" : ""}`,
      workspaceRulesSection(ws.rules, from.id),
    );
  }
  if (skills.length) {
    const list = skills.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ""} (${s.path})`).join("\n");
    add(
      "skills",
      "Skills index",
      join(input.den, "skills"),
      `# Skills\n\nRead a skill's SKILL.md with the read tool when its description matches the task.\n\n${list}`,
    );
  }
  const so = input.structuredOutput === undefined ? DEFAULT_STRUCTURED_OUTPUT_GUIDANCE : input.structuredOutput;
  if (so !== false && so.trim())
    add(
      "structured-output",
      "Structured output guidance",
      "wolf.yaml prompts.structuredOutput (default: DEFAULT_STRUCTURED_OUTPUT_GUIDANCE in packages/wolfd/src/wolfd/context/context.ts)",
      `# Structured output\n\n${so.trim()}`,
    );
  add("ending-turn", "Ending a turn", "packages/wolfd/src/wolfd/context/context.ts ENDING_TURN_GUIDANCE", `# Ending a turn\n\n${ENDING_TURN_GUIDANCE}`);
  return { identity, agents, claude, skills, instructions: blocks.map((b) => b.text).join("\n\n"), blocks };
}

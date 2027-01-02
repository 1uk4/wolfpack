import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childInstructions } from "@wolfpack/prompts";
import { DEFAULT_STRUCTURED_OUTPUT_GUIDANCE, composeProjectContext, findUp, listedSkills, loadSkills } from "./context.js";
import { invokedSkills } from "./skill-command.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wolfd-ctx-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const put = (rel: string, text: string) => {
  const p = join(home, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
};

describe("findUp", () => {
  it("nearest file wins, walking up to home", () => {
    put("AGENTS.md", "home agents");
    put("a/AGENTS.md", "a agents");
    mkdirSync(join(home, "a/b/c"), { recursive: true });
    expect(findUp("AGENTS.md", join(home, "a/b/c"), home)?.text).toBe("a agents");
    expect(findUp("AGENTS.md", join(home, "a"), home)?.text).toBe("a agents");
    expect(findUp("AGENTS.md", home, home)?.text).toBe("home agents");
  });

  it("does not look above home", () => {
    const inner = join(home, "inner");
    mkdirSync(inner);
    put("../wolfd-above-AGENTS.md", "x"); // sibling of home, never read
    expect(findUp("AGENTS.md", inner, inner)).toBeUndefined();
    expect(findUp("CLAUDE.md", inner, home)).toBeUndefined();
  });
});

describe("composeProjectContext", () => {
  it("composes identity, nearest AGENTS.md and CLAUDE.md independently, and skills", () => {
    put("AGENTS.md", "root agents");
    put("proj/CLAUDE.md", "proj claude");
    put("proj/sub/AGENTS.md", "sub agents");
    put("den/skills/alpha/SKILL.md", "---\nname: alpha-skill\ndescription: Does alpha things\n---\nbody");
    put("den/skills/beta/SKILL.md", "no frontmatter");
    mkdirSync(join(home, "den/skills/empty"), { recursive: true });
    const cwd = join(home, "proj/sub");
    const ctx = composeProjectContext({ name: "tester", domains: ["x", "y"], cwd, den: join(home, "den"), home });
    expect(ctx.agents?.text).toBe("sub agents"); // nearest wins; root's is shadowed
    expect(ctx.claude?.path).toBe(join(home, "proj/CLAUDE.md")); // CLAUDE.md found at a different level
    expect(ctx.skills.map((s) => s.name)).toEqual(["alpha-skill", "beta"]);
    expect(ctx.instructions).toContain("You are tester");
    expect(ctx.instructions).toContain("Domains: x, y");
    expect(ctx.instructions).toContain("sub agents");
    expect(ctx.instructions).not.toContain("root agents");
    expect(ctx.instructions).toContain("proj claude");
    expect(ctx.instructions).toContain("- alpha-skill: Does alpha things");
    expect(ctx.instructions).not.toContain("body");
  });

  it("works with nothing present", () => {
    const ctx = composeProjectContext({ name: "bare", cwd: home, den: join(home, "den"), home });
    expect(ctx.agents).toBeUndefined();
    expect(ctx.skills).toEqual([]);
    expect(ctx.instructions).toMatch(/^You are bare/);
  });

  describe("structured output guidance", () => {
    const base = () => ({ name: "w", cwd: home, den: join(home, "den"), home });
    it("is in the default instructions as a named section", () => {
      const ins = composeProjectContext(base()).instructions;
      expect(ins).toContain("# Structured output");
      for (const t of ["show_graph", "show_checklist", "show_decision", "show_view", "objectId"]) expect(ins).toContain(t);
      expect(DEFAULT_STRUCTURED_OUTPUT_GUIDANCE.split("\n").length).toBeLessThan(15);
    });
    it("a per-wolf string replaces the default", () => {
      const ins = composeProjectContext({ ...base(), structuredOutput: "Only use show_graph." }).instructions;
      expect(ins).toContain("# Structured output\n\nOnly use show_graph.");
      expect(ins).not.toContain("show_checklist");
    });
    it("an empty or whitespace string removes the section, like false", () => {
      for (const v of ["", "  \n "]) expect(composeProjectContext({ ...base(), structuredOutput: v }).instructions).not.toContain("Structured output");
    });
    it("false removes the section", () => {
      const ins = composeProjectContext({ ...base(), structuredOutput: false }).instructions;
      expect(ins).not.toContain("Structured output");
      expect(ins).not.toContain("show_graph");
    });
  });

  describe("workspace instructions", () => {
    const wolfHome = () => join(home, "wolf");
    const base = () => ({ name: "w", cwd: join(home, "ws/pkg"), den: join(home, "den"), home, wolfHome: wolfHome() });
    const hubWs = () => ({ id: "ranger", root: join(home, "ws"), source: "hub" as const, instructions: { text: "Hub says hi", revision: 4 } });

    it("a hub doc replaces the root AGENTS.md, keeps nested ones, and sits after the orchestrator rules, before the nested ones", () => {
      put("wolf/agent/AGENTS.md", "I am the owner");
      put("ws/AGENTS.md", "repo root rules");
      put("ws/pkg/AGENTS.md", "nested rules");
      const ins = composeProjectContext({ ...base(), workspace: hubWs() }).instructions;
      expect(ins).toContain("# Workspace instructions (ranger, r4)\n\nHub says hi");
      expect(ins).not.toContain("repo root rules");
      expect(ins).toContain("nested rules");
      const at = (t: string) => ins.indexOf(t);
      expect(at("I am the owner")).toBeLessThan(at("Orchestrator rules"));
      expect(at("Orchestrator rules")).toBeLessThan(at("Workspace instructions (ranger"));
      expect(at("Workspace instructions (ranger")).toBeLessThan(at("nested rules"));
    });

    it("a sibling feature worktree: the hub doc replaces the worktree's own root AGENTS.md, nested ones still load", () => {
      put("wt/feat/AGENTS.md", "worktree root rules");
      put("wt/feat/pkg/AGENTS.md", "worktree nested rules");
      const root = join(home, "wt/feat");
      const atRoot = composeProjectContext({ ...base(), cwd: root, workspace: { ...hubWs(), root } }).instructions;
      expect(atRoot).toContain("Hub says hi");
      expect(atRoot).not.toContain("worktree root rules");
      const nested = composeProjectContext({ ...base(), cwd: join(root, "pkg"), workspace: { ...hubWs(), root } }).instructions;
      expect(nested).toContain("worktree nested rules");
      expect(nested).not.toContain("worktree root rules");
    });

    it("a hub workspace without a doc loads no root AGENTS.md and warns; a repo workspace keeps today's behaviour", () => {
      put("ws/AGENTS.md", "repo root rules");
      const logs: string[] = [];
      const none = composeProjectContext({
        ...base(),
        log: (l) => logs.push(l),
        workspace: { id: "ranger", root: join(home, "ws"), source: "hub" },
      }).instructions;
      expect(none).not.toContain("repo root rules");
      expect(logs.join("\n")).toContain("ranger");
      const repo = composeProjectContext({ ...base(), workspace: { id: "ranger", root: join(home, "ws"), source: "repo" } }).instructions;
      expect(repo).toContain("repo root rules");
      expect(repo).not.toContain("Workspace instructions");
    });
  });

  describe("workspace rules", () => {
    const base = () => ({ name: "w", cwd: join(home, "ws"), den: join(home, "den"), home });
    const ws = (more: object) => ({ id: "ranger", root: join(home, "ws"), source: "repo" as const, ...more });
    const section =
      "# Workspace rules (set by the owner)\n\nWhere these differ from the repo's instructions or the standards, these rules win. Safety limits and tool permissions are unaffected.\n\nOne change per pull request.";
    const rules = "One change per pull request.";

    it("are added after the repo's AGENTS.md", () => {
      put("ws/AGENTS.md", "repo root rules");
      const ins = composeProjectContext({ ...base(), workspace: ws({ rules }) }).instructions;
      expect(ins).toContain("repo root rules");
      expect(ins).toContain(section);
      expect(ins.indexOf("repo root rules")).toBeLessThan(ins.indexOf(section));
    });

    it("are added after a hub document that replaces the AGENTS.md", () => {
      const instructions = { text: "Hub says hi", revision: 1 };
      const ins = composeProjectContext({ ...base(), workspace: ws({ source: "hub", instructions, rules }) }).instructions;
      expect(ins).toContain(section);
      expect(ins.indexOf("Hub says hi")).toBeLessThan(ins.indexOf(section));
    });

    it("reach a folder workspace with no instructions at all", () => {
      expect(composeProjectContext({ ...base(), workspace: ws({ source: "hub", rules }) }).instructions).toContain(section);
    });
  });

  describe("identity and orchestrator rules", () => {
    const wolfHome = () => join(home, "wolf");
    const base = () => ({ name: "w", cwd: join(home, "ws"), den: join(home, "den"), home, wolfHome: wolfHome() });

    it("loads <wolf-home>/agent/AGENTS.md as the identity, labelled with its path, before the walk's AGENTS.md", () => {
      put("wolf/agent/AGENTS.md", "I am the owner");
      put("ws/AGENTS.md", "workspace rules");
      const ctx = composeProjectContext(base());
      expect(ctx.identity?.path).toBe(join(wolfHome(), "agent/AGENTS.md"));
      const ins = ctx.instructions;
      expect(ins).toContain(`# Identity (${join(wolfHome(), "agent/AGENTS.md")})\n\nI am the owner`);
      expect(ins.indexOf("I am the owner")).toBeLessThan(ins.indexOf("workspace rules"));
    });

    it("wolf.yaml identity wins over the agent/ fallback", () => {
      put("wolf/agent/AGENTS.md", "fallback");
      put("elsewhere/ME.md", "explicit identity");
      const ins = composeProjectContext({ ...base(), identityFile: join(home, "elsewhere/ME.md") }).instructions;
      expect(ins).toContain("explicit identity");
      expect(ins).not.toContain("fallback");
    });

    it("includes the orchestrator rules (wolfd wording) and the roster", () => {
      put("wolf/agent/agents/zed.md", "---\nname: zed\ndescription: Does zed\n---\nprompt");
      const ins = composeProjectContext(base()).instructions;
      expect(ins).toContain("# Orchestrator rules");
      expect(ins).toContain("You are the orchestrator");
      expect(ins).toContain("console's subagent modal");
      expect(ins).toMatch(/Subagent roster:\n• /);
      expect(ins).toContain("• zed");
      expect(ins).toContain("scout");
    });

    it("a missing identity file is skipped with a debug log", () => {
      const logs: string[] = [];
      const ctx = composeProjectContext({ ...base(), log: (l) => logs.push(l) });
      expect(ctx.identity).toBeUndefined();
      expect(ctx.instructions).not.toContain("# Identity");
      expect(logs.some((l) => l.startsWith("debug:") && l.includes("agent/AGENTS.md"))).toBe(true);
    });

    it("does not repeat the identity when the walk finds the same file", () => {
      put("wolf/agent/AGENTS.md", "same file once");
      const ins = composeProjectContext({ ...base(), cwd: join(home, "wolf/agent") }).instructions;
      expect(ins.split("same file once").length - 1).toBe(1);
      expect(ins).not.toContain("# AGENTS.md");
    });

    it("a feature workspace gets the same sections", () => {
      put("wolf/agent/AGENTS.md", "identity text");
      const ins = composeProjectContext({ ...base(), cwd: join(home, "wolf/workspaces/feat") }).instructions;
      expect(ins).toContain("identity text");
      expect(ins).toContain("# Orchestrator rules");
    });

    it("a subagent thread keeps only its profile prompt (neither section)", () => {
      put("wolf/agent/AGENTS.md", "identity text");
      const out = childInstructions({ name: "scout", description: "d", body: "Scout prompt." } as never, "scout-1", "/w");
      expect(out).toContain("Scout prompt.");
      expect(out).not.toContain("identity text");
      expect(out).not.toContain("orchestrator");
    });

    it("without a wolfHome (not a wolf process) neither section appears", () => {
      const ins = composeProjectContext({ name: "w", cwd: home, den: join(home, "den"), home }).instructions;
      expect(ins).not.toContain("# Identity");
      expect(ins).not.toContain("Orchestrator");
    });
  });

  it("loadSkills tolerates a missing skills dir", () => {
    expect(loadSkills(join(home, "nope"))).toEqual([]);
  });
});

describe("orchestrator rules in the system prompt", () => {
  const golden = readFileSync(join(__dirname, "..", "testing", "__fixtures__", "orchestrator-rules-wolfd.golden.txt"), "utf8");
  const compose = () => {
    mkdirSync(join(home, "wolf", "agent"), { recursive: true });
    const ops = join(home, "ops.md");
    writeFileSync(ops, "ops");
    process.env.WOLFPACK_OPS_REF = ops;
    try {
      return { ops, text: composeProjectContext({ name: "w", cwd: home, den: join(home, "den"), home, wolfHome: join(home, "wolf") }).instructions };
    } finally {
      delete process.env.WOLFPACK_OPS_REF;
    }
  };

  it("is byte-identical to the pre-registry rules when the wolf has no override", () => {
    const { ops, text } = compose();
    expect(text).toContain(`# Orchestrator rules\n\n${golden.replaceAll("@@OPS@@", ops)}\n\nSubagent roster:`);
  });

  it("uses the wolf's override instead", () => {
    put("wolf/agent/prompts/orchestrator-rules.md", "MY RULES");
    expect(compose().text).toContain("# Orchestrator rules\n\nMY RULES\n\nSubagent roster:");
  });
});

describe("a typed-only skill", () => {
  const skill = (name: string, more = "") => `---\nname: ${name}\ndescription: About ${name}\n${more}---\nSteps of ${name}.\n`;
  const TYPED = "disable-model-invocation: True\n";
  const compose = () => composeProjectContext({ name: "w", cwd: home, den: join(home, "den"), home });

  it("is left out of the skills index, and with nothing else to list there is no Skills block", () => {
    put("den/skills/deploy/SKILL.md", skill("deploy", TYPED));
    put("den/skills/notes/SKILL.md", skill("notes", "disable-model-invocation: false\n"));
    const some = compose();
    expect(some.instructions).toContain("- notes: About notes");
    expect(some.instructions).not.toContain("deploy");
    rmSync(join(home, "den/skills/notes"), { recursive: true });
    const none = compose();
    expect(none.blocks.map((b) => b.id)).not.toContain("skills");
    expect(none.instructions).not.toContain("# Skills");
  });

  it("is still loaded when the owner types its command", () => {
    put("den/skills/deploy/SKILL.md", skill("deploy", TYPED));
    expect(invokedSkills(join(home, "den"), ["/deploy now"])).toContain("Steps of deploy.");
  });

  it("still hides a pack skill of the same name", () => {
    put("den/skills/deploy/SKILL.md", skill("deploy", TYPED));
    put("den/cache/pack-skills/ship/SKILL.md", skill("deploy"));
    expect(compose().instructions).not.toContain("About deploy");
    expect(invokedSkills(join(home, "den"), ["/deploy"])).toContain("wolf skill");
  });

  it("changes the listed skills when only the setting is switched, so the next turn recomposes", () => {
    const listed = () => listedSkills(join(home, "den")).map((s) => s.name);
    put("den/skills/deploy/SKILL.md", skill("deploy"));
    expect(listed()).toEqual(["deploy"]);
    put("den/skills/deploy/SKILL.md", skill("deploy", TYPED));
    expect(listed()).toEqual([]);
  });
});

describe("system prompt blocks", () => {
  it("returns every part of the prompt as a block with its source; the blocks join to the instructions byte for byte", () => {
    put("wolf/agent/AGENTS.md", "I am the owner");
    put("ws/AGENTS.md", "workspace rules");
    put("ws/CLAUDE.md", "claude rules");
    put("den/skills/a/SKILL.md", "---\nname: a\ndescription: d\n---\n");
    const ctx = composeProjectContext({ name: "w", cwd: join(home, "ws"), den: join(home, "den"), home, wolfHome: join(home, "wolf") });
    expect(ctx.blocks.map((b) => b.id)).toEqual(["header", "identity", "orchestrator", "agents-md", "claude-md", "skills", "structured-output", "ending-turn"]);
    const ending = ctx.blocks.find((b) => b.id === "ending-turn")!.text;
    expect(ending).toContain("Write a normal message first");
    expect(ending).toMatch(/Lay out the trade-off first, then the choice/);
    expect(ending).toContain("call ask");
    // the blocks this file owns never name the retired brief tool (the orchestrator rules live in packages/agents)
    expect(
      ctx.blocks
        .filter((b) => b.id !== "orchestrator")
        .map((b) => b.text)
        .join("\n"),
    ).not.toMatch(/\bbrief\b/i);
    expect(ctx.blocks.map((b) => b.text).join("\n\n")).toBe(ctx.instructions);
    const src = Object.fromEntries(ctx.blocks.map((b) => [b.id, b.source]));
    expect(src.identity).toBe(join(home, "wolf/agent/AGENTS.md"));
    expect(src["agents-md"]).toBe(join(home, "ws/AGENTS.md"));
    expect(src["claude-md"]).toBe(join(home, "ws/CLAUDE.md"));
    expect(src.skills).toBe(join(home, "den/skills"));
    expect(src.structuredOutput ?? src["structured-output"]).toContain("wolf.yaml prompts.structuredOutput");
    expect(src.orchestrator).toContain("packages/agents/prompts/orchestrator-rules.md");
    expect(src.header).toBe("packages/wolfd/src/wolfd/context/context.ts");
  });
});

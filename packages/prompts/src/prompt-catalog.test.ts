// wolfpack-test: no-cache
/** The read-only prompt catalog: registry integrity, the source-scan guard, and the real pi-durable compaction text. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { memoryPromptDefs } from "@wolfpack/memory/consolidation";
import { readOnlyCatalog } from "./prompt-catalog.js";

const blocks = [{ id: "header", label: "Header", source: "context.ts", text: "You are w." }];
const tools = [{ name: "show_graph", description: "Show a graph.", extension: "wolfpack-objects" }];
const catalog = () => readOnlyCatalog({ blocks, tools });

describe("read-only prompt catalog", () => {
  it("every id is unique, has a non-empty default and declares exactly the {{placeholders}} its text uses", () => {
    const all = catalog();
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    for (const e of all) {
      expect(e.text.trim().length, e.id).toBeGreaterThan(0);
      const used = [...new Set([...e.text.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)].map((m) => m[1]))].sort();
      expect([...e.placeholders].sort(), e.id).toEqual(used);
      expect(e.user, e.id).not.toBe("");
      expect(e.file, e.id).not.toBe("");
    }
  });

  it("serves the wolf's blocks and tool descriptions as given, tagged system-block and tool", () => {
    const all = catalog();
    expect(all.find((e) => e.id === "system.header")).toMatchObject({ kind: "system-block", text: "You are w.", file: "context.ts", scope: "wolf" });
    expect(all.find((e) => e.id === "tool.show_graph")).toMatchObject({ kind: "tool", text: "Show a graph." });
  });

  it("pipeline prompts carry their locked output contract; the observer's is an object with observations", () => {
    const obs = catalog().find((e) => e.id === "pipeline.observer");
    expect(obs?.kind).toBe("pipeline");
    const c = JSON.parse(obs!.contract!);
    expect(c.type).toBe("object");
    expect(Object.keys(c.properties)).toContain("observations");
  });

  it("context snippets injected into a prompt (work context, running digest) have no output contract: nothing parses a reply against them", () => {
    const ids = ["pipeline.active-work-header", "pipeline.success-criteria-line", "pipeline.stage-context.in_build", "pipeline.pack-digest"];
    for (const id of ids) expect(catalog().find((e) => e.id === id)?.contract, id).toBeUndefined();
  });

  it("lists the per-request sections and the injected messages, with the wording the code really sends", () => {
    const all = catalog();
    for (const s of ["wolf_memory", "wolf_memory_retired", "kb_access", "task_tools", "task_tools_graduation", "active_task"])
      expect(all.find((e) => e.id === `request.${s}`)?.kind, s).toBe("request-section");
    // The den list names the legacy folder, and in a focus den the three places; both come from the one renderer text.
    expect(all.find((e) => e.id === "request.wolf_memory")?.text).toMatch(
      /^Wolf <wolf>'s den topics not yet in the shared KB \(<count>\), in <den>\/memory\/topics\/:\n/,
    );
    expect(all.find((e) => e.id === "request.wolf_memory_focus")?.text).toMatch(
      /^Wolf <wolf>'s den topics not yet in the shared KB \(<count>\), in <den>\/ \(<workspace>\/topics\/, pack\/topics\/, inbox\/\):\n/,
    );
    expect(all.find((e) => e.id === "delivery.continue-prompt")?.text).toMatch(/^If more work remains, call the next tool;/);
    expect(all.find((e) => e.id === "delivery.task-notice")?.text).toBe("Task update: stage in_build → shipped; Record updated");
    expect(all.find((e) => e.id === "delivery.subagent-completed")?.text).toMatch(/^Sub-agent "<name>" completed \(/);
    expect(all.find((e) => e.id === "delivery.subagent-child-instructions")?.text).toContain('You are the sub-agent "<name>"');
    expect(all.find((e) => e.id === "delivery.subagent-child-instructions")?.text).toContain("Your working directory is <cwd>.");
    expect(all.find((e) => e.id === "delivery.guard-worker")?.text).toMatch(/^Blocked by/);
  });

  it("returns the real pi-durable compaction text, read from the installed package", () => {
    const all = catalog();
    expect(all.find((e) => e.id === "compaction.pi-durable-system")?.text).toMatch(/^You are a context summarization assistant\./);
    expect(all.find((e) => e.id === "compaction.pi-durable-instructions")?.text).toContain("Use this EXACT format:");
    expect(all.find((e) => e.id === "compaction.pi-durable-system")?.file).toMatch(
      /^@earendil-works\/pi-durable@\d+\.\d+\.\d+ dist\/harness\/compaction\.js SUMMARIZATION_SYSTEM_PROMPT$/,
    );
  });

  it("source scan: every *_SYSTEM constant the memory and harness sources use is registered here or is a hub sweep prompt", () => {
    const root = join(__dirname, "..", "..");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        if (n === "node_modules" || n === "dist") return [];
        return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
      });
    const found = new Set<string>();
    for (const pkg of ["memory", "wolfd", "prompts"]) {
      for (const f of walk(join(root, pkg, "src"))) {
        for (const m of readFileSync(f, "utf8").matchAll(/\b([A-Z][A-Z_]*_SYSTEM|DISTILL_GRADUATION(?:_STANDING)?)\b/g)) found.add(m[1]!);
      }
    }
    const hub = new Set(
      [...readFileSync(join(root, "hubd", "src", "services", "settings", "settings.ts"), "utf8").matchAll(/\b([A-Z][A-Z_]*_SYSTEM)\b/g)].map((m) => m[1]!),
    );
    // The editable memory.* prompts name their constant last in `file` ("<path> CONSOLIDATE_SYSTEM"); they have no read-only twin here.
    const editable = memoryPromptDefs().map((d) => d.file.split(" ").pop()!);
    const registered = new Set([...catalog().flatMap((e) => e.constants ?? []), ...editable]);
    const missing = [...found].filter((c) => !registered.has(c) && !hub.has(c));
    expect(missing).toEqual([]);
    expect(found.size).toBeGreaterThan(5);
  });
});

describe("catalog shape metadata", () => {
  it("marks fragments with what they are part of, and finds parts only by headings", () => {
    const all = catalog();
    expect(all.find((e) => e.id === "pipeline.observer-user")).toMatchObject({ shape: "fragment", partOf: "pipeline.observer" });
    expect(all.find((e) => e.id === "pipeline.distill")).toMatchObject({ shape: "complete" });
    expect(all.find((e) => e.id === "system.header")?.parts).toBeUndefined();
    const withParts = readOnlyCatalog({ blocks: [{ id: "x", label: "X", source: "x.ts", text: "## Role\nYou are.\n\n## Rules\n- a" }], tools: [] }).find(
      (e) => e.id === "system.x",
    );
    expect(withParts?.parts?.map((p) => [p.kind, p.marker])).toEqual([
      ["role", "## Role"],
      ["rules", "## Rules"],
    ]);
  });
});

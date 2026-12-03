import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CONSOLIDATE_SYSTEM } from "@wolfpack/engine";
import { PromptWriteError, resetPromptOverride, resolvePrompt, writePromptOverride } from "@wolfpack/agents";
import { buildConsolidationPrompt } from "./consolidation-prompt.js";
import { MEMORY_PROMPT_IDS } from "./prompt-templates.js";
import { durableSessionTopics, type PoolObservation } from "./consolidation.js";

let home: string;
let den: string;
const obs: PoolObservation[] = [{ timestamp: "2026-10-20T10:00:00Z", content: "likes tea", domain: "personal" } as PoolObservation];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "memory-templates-"));
  den = join(home, "den");
  mkdirSync(den, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const legacy = (wolfHome?: string) => buildConsolidationPrompt({ wolfDen: den, observations: obs, ...(wolfHome ? { wolfHome } : {}) });
const session = (wolfHome?: string) => buildConsolidationPrompt({ wolfDen: den, sessionTopics: durableSessionTopics(den), observations: obs, ...(wolfHome ? { wolfHome } : {}) });
const code = (fn: () => unknown): PromptWriteError | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof PromptWriteError ? e : undefined;
  }
  return undefined;
};

describe("memory prompt templates", () => {
  it("with no edit the legacy and session prompts are exactly what shipped before templates existed", () => {
    // The pre-template inline literal, copied here as the independent expectation.
    const expectedLegacy = `===== OBSERVATIONS TO CONSOLIDATE =====
[o1] 2026-10-20T10:00:00Z [personal]  likes tea
===== END OBSERVATIONS =====

===== EXISTING TOPICS =====
(empty — no topics yet)
===== END TOPICS =====

Fold the observations into topics. For each group of related observations, decide MERGE (into existing topic), CREATE (new topic), or SKIP (not worth persisting).

Domain tags [domain] appear on observations. When creating or merging topics, set the domain field to the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.`;
    expect(legacy(home).prompt).toBe(expectedLegacy);
    expect(legacy().prompt).toBe(expectedLegacy);
    expect(session(home).prompt).toBe(session().prompt);
    expect(session(home).system).toBe(CONSOLIDATE_SYSTEM);
  });

  it("an edit changes the built prompt and its token count; a good edit is used, not dropped", () => {
    const before = session(home);
    const edited = resolvePrompt(MEMORY_PROMPT_IDS.user, home).text.replace("Fold the observations into session topics.", "Fold the observations into session topics, tersely and in the owner's language.");
    writePromptOverride(home, MEMORY_PROMPT_IDS.user, edited);
    const after = session(home);
    expect(after.prompt).toContain("tersely and in the owner's language");
    expect(after.tokens.prompt).toBeGreaterThan(before.tokens.prompt);
    expect(session().prompt).toBe(before.prompt); // another wolf (no home) keeps the default
  });

  it("reset restores the shipped default byte for byte and never removes it", () => {
    const shipped = session(home).prompt;
    writePromptOverride(home, MEMORY_PROMPT_IDS.legacyUser, "{{obsLines}} / {{existingSection}}");
    expect(legacy(home).prompt).toBe("[o1] 2026-10-20T10:00:00Z [personal]  likes tea / (empty — no topics yet)");
    const reset = resetPromptOverride(home, MEMORY_PROMPT_IDS.legacyUser);
    expect(reset.source).toBe("default");
    expect(legacy(home).prompt).toBe(legacy().prompt);
    expect(session(home).prompt).toBe(shipped);
    expect(existsSync(join(home, "agent", "prompts", `${MEMORY_PROMPT_IDS.legacyUser}.md`))).toBe(false);
  });

  it("refuses an edit with a missing or an unknown placeholder, names them, and writes nothing", () => {
    const user = resolvePrompt(MEMORY_PROMPT_IDS.user, home).text;
    const missing = code(() => writePromptOverride(home, MEMORY_PROMPT_IDS.user, user.replace("{{journeyBlock}}", "")));
    expect(missing?.code).toBe("placeholder");
    expect(missing?.placeholders).toEqual({ missing: ["journeyBlock"], unknown: [] });
    expect(missing?.message).toContain("{{journeyBlock}}");
    const extra = code(() => writePromptOverride(home, MEMORY_PROMPT_IDS.user, `${user}\n{{surprise}}`));
    expect(extra?.placeholders).toEqual({ missing: [], unknown: ["surprise"] });
    expect(extra?.message).toContain("{{surprise}}");
    expect(resolvePrompt(MEMORY_PROMPT_IDS.user, home).source).toBe("default");
  });

  it("a valid override file already on disk is the template the next run uses", () => {
    mkdirSync(join(home, "agent", "prompts"), { recursive: true });
    writeFileSync(join(home, "agent", "prompts", `${MEMORY_PROMPT_IDS.system}.md`), "CUSTOM SYSTEM");
    writeFileSync(join(home, "agent", "prompts", `${MEMORY_PROMPT_IDS.user}.md`), "{{obsLines}} | {{existingSection}} | {{journeyBlock}}");
    expect(session(home).system).toBe("CUSTOM SYSTEM");
    expect(session(home).prompt).toBe("2026-10-20T10:00:00Z [personal]  likes tea | (empty — no session memory yet) | ");
  });

  it("a hand-edited file on disk that drops or adds a placeholder falls back to the shipped default and warns", () => {
    mkdirSync(join(home, "agent", "prompts"), { recursive: true });
    writeFileSync(join(home, "agent", "prompts", `${MEMORY_PROMPT_IDS.user}.md`), "{{obsLines}} {{journeyBlock}} {{surprise}}");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(session(home).prompt).toBe(session().prompt);
      session(home); // a second and third call: the warning is once per process per prompt id
      legacy(home);
      const msg = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(msg).toContain("existingSection");
      expect(msg).toContain("surprise");
      expect(warn.mock.calls.filter((c) => String(c[0]).includes(`"${MEMORY_PROMPT_IDS.user}"`))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

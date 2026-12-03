import { CONSOLIDATE_SYSTEM } from "@wolfpack/engine";
import { SESSION_CONSOLIDATION_USER_PROMPT } from "@wolfpack/memory";
import { placeholdersIn, registerPromptDef, resolvePrompt, type PromptDef } from "@wolfpack/agents";

/**
 * The legacy (pool to den) consolidation user prompt, as it was written inline in consolidation.ts, with its two slots as
 * `{{obsLines}}` and `{{existingSection}}`. Not one character of the surrounding text changed.
 */
export const LEGACY_CONSOLIDATION_USER_PROMPT = `===== OBSERVATIONS TO CONSOLIDATE =====
{{obsLines}}
===== END OBSERVATIONS =====

===== EXISTING TOPICS =====
{{existingSection}}
===== END TOPICS =====

Fold the observations into topics. For each group of related observations, decide MERGE (into existing topic), CREATE (new topic), or SKIP (not worth persisting).

Domain tags [domain] appear on observations. When creating or merging topics, set the domain field to the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.`;

/** Ids of the editable memory prompts (store "prompts", per wolf). */
export const MEMORY_PROMPT_IDS = {
  system: "memory.consolidate-system",
  user: "memory.consolidate-user",
  legacyUser: "memory.consolidate-legacy-user",
} as const;

const FILE = "packages/harness/src/memory/prompt-templates.ts";
const APPLIES = "on the wolf's next consolidation (the template is read from disk at every run)";
const USER = "memory consolidation (per wolf)";

function def(id: string, label: string, file: string, defaultText: string): PromptDef & { defaultText: string } {
  return { id, group: "memory", label, editable: true, placeholders: placeholdersIn(defaultText), user: USER, file, store: "prompts", name: id, applies: APPLIES, defaultText, checkPlaceholders: true };
}

/** The memory prompts as editable defs (the text of each default is the constant the code ships). */
export function memoryPromptDefs(): Array<PromptDef & { defaultText: string }> {
  return [
    def(MEMORY_PROMPT_IDS.system, "Consolidation system prompt", "packages/engine/src/config/prompts/memory.ts CONSOLIDATE_SYSTEM", CONSOLIDATE_SYSTEM),
    def(MEMORY_PROMPT_IDS.user, "Consolidation user prompt (session topics)", "packages/memory/src/config/prompts/consolidations.ts SESSION_CONSOLIDATION_USER_PROMPT", SESSION_CONSOLIDATION_USER_PROMPT),
    def(MEMORY_PROMPT_IDS.legacyUser, "Consolidation user prompt (legacy pool to den)", `${FILE} LEGACY_CONSOLIDATION_USER_PROMPT`, LEGACY_CONSOLIDATION_USER_PROMPT),
  ];
}

/** Register the memory prompts in the editable registry (idempotent). Runs when this module loads. */
export function registerMemoryPrompts(): void {
  for (const d of memoryPromptDefs()) registerPromptDef(d);
}
registerMemoryPrompts();

export interface MemoryTemplates {
  system: string;
  user: string;
  legacyUser: string;
}

/** The templates a wolf's next consolidation uses: its override, else the shipped default. No home: the defaults. */
export function resolveMemoryTemplates(wolfHome?: string): MemoryTemplates {
  return {
    system: resolvePrompt(MEMORY_PROMPT_IDS.system, wolfHome).text,
    user: resolvePrompt(MEMORY_PROMPT_IDS.user, wolfHome).text,
    legacyUser: resolvePrompt(MEMORY_PROMPT_IDS.legacyUser, wolfHome).text,
  };
}

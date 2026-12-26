import { CONSOLIDATE_SYSTEM } from "@wolfpack/engine";
import { SESSION_CONSOLIDATION_USER_PROMPT } from "../index.js";
import { placeholdersIn, registerPromptDef, resolvePrompt, type PromptDef } from "@wolfpack/agents";

/** Ids of the editable memory prompts (store "prompts", per wolf). */
export const MEMORY_PROMPT_IDS = {
  system: "memory.consolidate-system",
  user: "memory.consolidate-user",
} as const;

const APPLIES = "on the wolf's next consolidation (the template is read from disk at every run)";
const USER = "memory consolidation (per wolf)";

function def(id: string, label: string, file: string, defaultText: string): PromptDef & { defaultText: string } {
  return {
    id,
    group: "memory",
    label,
    editable: true,
    placeholders: placeholdersIn(defaultText),
    user: USER,
    file,
    store: "prompts",
    name: id,
    applies: APPLIES,
    defaultText,
    checkPlaceholders: true,
  };
}

/** The memory prompts as editable defs (the text of each default is the constant the code ships). */
export function memoryPromptDefs(): Array<PromptDef & { defaultText: string }> {
  return [
    def(MEMORY_PROMPT_IDS.system, "Consolidation system prompt", "packages/engine/src/prompts/memory.ts CONSOLIDATE_SYSTEM", CONSOLIDATE_SYSTEM),
    def(
      MEMORY_PROMPT_IDS.user,
      "Consolidation user prompt (session topics)",
      "packages/memory/src/config/prompts/consolidations.ts SESSION_CONSOLIDATION_USER_PROMPT",
      SESSION_CONSOLIDATION_USER_PROMPT,
    ),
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
}

/** Prompt ids already warned about: the fallback is resolved on every call, the warning is once per process. */
const warnedFallback = new Set<string>();

/** The templates a wolf's next consolidation uses: its override, else the shipped default. No home: the defaults. */
export function resolveMemoryTemplates(wolfHome?: string): MemoryTemplates {
  // A file edited by hand on disk skips the write-time placeholder check. One that drops or adds a placeholder
  // (say {{existingSection}}) would make the model write blind, so the shipped default is used instead.
  const pick = (id: string): string => {
    const r = resolvePrompt(id, wolfHome);
    if (r.source !== "override") return r.text;
    const base = resolvePrompt(id).text;
    const want = placeholdersIn(base);
    const have = placeholdersIn(r.text);
    const missing = want.filter((p) => !have.includes(p));
    const unknown = have.filter((p) => !want.includes(p));
    if (!missing.length && !unknown.length) return r.text;
    const names = [...missing.map((p) => `missing {{${p}}}`), ...unknown.map((p) => `unknown {{${p}}}`)].join(", ");
    if (!warnedFallback.has(id)) {
      warnedFallback.add(id);
      console.warn(`memory prompt "${id}": override on disk ignored, the shipped default is used (${names})`);
    }
    return base;
  };
  return { system: pick(MEMORY_PROMPT_IDS.system), user: pick(MEMORY_PROMPT_IDS.user) };
}

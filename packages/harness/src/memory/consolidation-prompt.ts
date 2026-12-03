import {
  changedSince,
  fillPromptTemplate,
  indexLine,
  readConsolidateState,
  denLayout,
  readDenTopics,
  readPlacedDenTopics,
  readJourney,
  readTopics,
  renderExistingSection,
  type SectionTopic,
} from "@wolfpack/memory";
import { join } from "node:path";
import { resolveMemoryTemplates } from "./prompt-templates.js";
import type { PoolObservation, SessionTopicsLocation } from "./consolidation.js";

export interface BuildConsolidationPromptInput {
  wolfDen: string;
  /** Set: session mode (what the daemon runs). Omitted: the legacy pool → den mode. */
  sessionTopics?: SessionTopicsLocation;
  /** The den-bound observations the call would carry (already filtered of work-tagged ones). */
  observations: readonly PoolObservation[];
  /** `buildDomainContext(...)` of the wolf's domains, "" for none. */
  domainCtx?: string;
  /** The wolf home: its edited memory prompt templates (`<home>/agent/prompts/memory.*.md`) apply. Unset: the shipped defaults. */
  wolfHome?: string;
  /** Topic ids to send in full whatever the marker says (the bounded merge-safety rerun). */
  forceFull?: ReadonlySet<string>;
}

export interface BuiltConsolidationPrompt {
  system: string;
  prompt: string;
  /** Ids sent with their full body. */
  full: string[];
  /** Ids sent as one index line. */
  index: string[];
  /** Tokens as the pool counts them (chars / 4, rounded up). */
  tokens: { system: number; prompt: number; index: number; total: number };
}

/** The marker scope of a consolidation: the session's topics, or the den's for the legacy path. */
export const markerScope = (loc?: SessionTopicsLocation): string => (loc ? `session:${loc.sessionId}` : "den");

const tokensOf = (s: string): number => Math.ceil(s.length / 4);

/** Both modes of a focus den, and the legacy pool-to-den mode, ask for the same citation. */
const CITE_RULE = `\n\nEach observation line starts with its number [oN]. For every action that writes a topic (merge or create), also return "sources": the numbers of the observations folded into it, e.g. ["o1","o4"].`;

const DOMAIN_RULE = (domainCtx: string): string =>
  `\n\nObservations carry domain tags [domain]. When creating or merging topics, set the domain field to match the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.\n\n${domainCtx}`;

/**
 * The exact system and user prompt of the next consolidation call: no model call, no writes. Topics changed since
 * the last successful run go in full; the rest as one index line each. No marker: every topic in full.
 */
export function buildConsolidationPrompt(input: BuildConsolidationPromptInput): BuiltConsolidationPrompt {
  const { wolfDen, sessionTopics, observations, domainCtx = "" } = input;
  const templates = resolveMemoryTemplates(input.wolfHome);
  const root = sessionTopics ? join(sessionTopics.memoryRoot, sessionTopics.sessionId) : undefined;
  const focus = denLayout(wolfDen) === "focus";
  const topics = root ? readTopics(root) : focus ? readPlacedDenTopics(wolfDen) : readDenTopics(wolfDen);
  const changed = changedSince(readConsolidateState(wolfDen, markerScope(sessionTopics)), topics);
  if (changed) for (const id of input.forceFull ?? []) changed.add(id);

  let system: string;
  let prompt: string;
  let section: ReturnType<typeof renderExistingSection>;
  if (root) {
    // Focus layout: each observation carries its [oN] id and the model cites them per topic, so code can file the topic.
    const obsLines = observations.map((o, i) => `${focus ? `[o${i + 1}] ` : ""}${o.timestamp}${o.domain ? ` [${o.domain}]` : ""}  ${o.content}`).join("\n");
    const journey = readJourney(root);
    section = renderExistingSection(topics, changed, "(empty — no session memory yet)");
    prompt = fillPromptTemplate(templates.user, {
      obsLines,
      existingSection: section.text,
      journeyBlock: journey ? `===== CURRENT JOURNEY =====\n${journey}\n===== END JOURNEY =====\n` : "",
    });
    system = templates.system + (focus ? CITE_RULE : "") + (domainCtx ? DOMAIN_RULE(domainCtx) : "");
  } else {
    const obsLines = observations
      .map((o, i) => `[o${i + 1}] ${o.timestamp}${o.domain ? ` [${o.domain}]` : ""}  ${o.content}`)
      .join("\n");
    section = renderExistingSection(topics, changed, "(empty — no topics yet)");
    prompt = fillPromptTemplate(templates.legacyUser, { obsLines, existingSection: section.text });
    system = `${templates.system}${CITE_RULE}${domainCtx ? DOMAIN_RULE(domainCtx) : ""}`;
  }

  const byId = new Map<string, SectionTopic>(topics.map((t) => [t.id, t]));
  const indexChars = section.index.map((id) => indexLine(byId.get(id)!)).join("\n");
  const sys = tokensOf(system);
  const usr = tokensOf(prompt);
  return { system, prompt, full: section.full, index: section.index, tokens: { system: sys, prompt: usr, index: tokensOf(indexChars), total: sys + usr } };
}

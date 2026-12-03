import { CONSOLIDATE_SYSTEM } from "@wolfpack/engine";
import {

  SESSION_CONSOLIDATION_USER_PROMPT,
  changedSince,
  fillPromptTemplate,
  indexLine,
  readConsolidateState,
  readDenTopics,
  readJourney,
  readTopics,
  renderExistingSection,
  type SectionTopic,
} from "@wolfpack/memory";
import { join } from "node:path";
import type { PoolObservation, SessionTopicsLocation } from "./consolidation.js";

export interface BuildConsolidationPromptInput {
  wolfDen: string;
  /** Set: session mode (what the daemon runs). Omitted: the legacy pool → den mode. */
  sessionTopics?: SessionTopicsLocation;
  /** The den-bound observations the call would carry (already filtered of work-tagged ones). */
  observations: readonly PoolObservation[];
  /** `buildDomainContext(...)` of the wolf's domains, "" for none. */
  domainCtx?: string;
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

const tokensOf = (s: string): number => Math.ceil(s.length / 4);

const DOMAIN_RULE = (domainCtx: string): string =>
  `\n\nObservations carry domain tags [domain]. When creating or merging topics, set the domain field to match the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.\n\n${domainCtx}`;

/**
 * The exact system and user prompt of the next consolidation call: no model call, no writes. Topics changed since
 * the last successful run go in full; the rest as one index line each. No marker: every topic in full.
 */
export function buildConsolidationPrompt(input: BuildConsolidationPromptInput): BuiltConsolidationPrompt {
  const { wolfDen, sessionTopics, observations, domainCtx = "" } = input;
  const root = sessionTopics ? join(sessionTopics.memoryRoot, sessionTopics.sessionId) : undefined;
  const topics = root ? readTopics(root) : readDenTopics(wolfDen);
  const changed = changedSince(readConsolidateState(wolfDen), topics);
  if (changed) for (const id of input.forceFull ?? []) changed.add(id);

  let system: string;
  let prompt: string;
  let section: ReturnType<typeof renderExistingSection>;
  if (root) {
    const obsLines = observations.map((o) => `${o.timestamp}${o.domain ? ` [${o.domain}]` : ""}  ${o.content}`).join("\n");
    const journey = readJourney(root);
    section = renderExistingSection(topics, changed, "(empty — no session memory yet)");
    prompt = fillPromptTemplate(SESSION_CONSOLIDATION_USER_PROMPT, {
      obsLines,
      existingSection: section.text,
      journeyBlock: journey ? `===== CURRENT JOURNEY =====\n${journey}\n===== END JOURNEY =====\n` : "",
    });
    system = CONSOLIDATE_SYSTEM + (domainCtx ? DOMAIN_RULE(domainCtx) : "");
  } else {
    const obsLines = observations
      .map((o, i) => `[o${i + 1}] ${o.timestamp}${o.domain ? ` [${o.domain}]` : ""}  ${o.content}`)
      .join("\n");
    section = renderExistingSection(topics, changed, "(empty — no topics yet)");
    prompt = `===== OBSERVATIONS TO CONSOLIDATE =====
${obsLines}
===== END OBSERVATIONS =====

===== EXISTING TOPICS =====
${section.text}
===== END TOPICS =====

Fold the observations into topics. For each group of related observations, decide MERGE (into existing topic), CREATE (new topic), or SKIP (not worth persisting).

Domain tags [domain] appear on observations. When creating or merging topics, set the domain field to the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.`;
    system = `${CONSOLIDATE_SYSTEM}\n\nEach observation line starts with its number [oN]. For every action that writes a topic (merge or create), also return "sources": the numbers of the observations folded into it, e.g. ["o1","o4"].${domainCtx ? DOMAIN_RULE(domainCtx) : ""}`;
  }

  const byId = new Map<string, SectionTopic>(topics.map((t) => [t.id, t]));
  const indexChars = section.index.map((id) => indexLine(byId.get(id)!)).join("\n");
  const sys = tokensOf(system);
  const usr = tokensOf(prompt);
  return { system, prompt, full: section.full, index: section.index, tokens: { system: sys, prompt: usr, index: tokensOf(indexChars), total: sys + usr } };
}

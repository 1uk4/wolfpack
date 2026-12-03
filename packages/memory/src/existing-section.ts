import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

/** What the existing-topics section needs from a topic (session topic or den topic). */
export interface SectionTopic {
  id: string;
  title: string;
  summary: string;
  body: string;
}

export interface ExistingSection {
  text: string;
  /** Topic ids sent with their full body, in order. */
  full: string[];
  /** Topic ids sent as one index line, sorted by id. */
  index: string[];
}

const INDEX_HEADER =
  "===== UNCHANGED TOPICS (index only) =====\n" +
  "These topics already exist and did not change since the last consolidation. Their bodies are omitted here. " +
  "Do not create a duplicate of any of them. To fold an observation into one, return a MERGE with its id: it is then re-sent to you in full.\n";

/** One index line: `- <id> — <title>: <summary>`; falls back to the first non-empty body line (160 chars), else `(no summary)`. */
export function indexLine(t: SectionTopic): string {
  const summary = t.summary.trim();
  const firstBody = t.body.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
  const text = summary || (firstBody ? firstBody.slice(0, 160) : "(no summary)");
  return `- ${t.id} — ${t.title}: ${text}`;
}

/**
 * The one renderer of the existing-topics section. `changed === null` sends every topic in full (today's format,
 * byte for byte); otherwise topics in `changed` go in full and the rest as one index line each.
 */
export function renderExistingSection(topics: readonly SectionTopic[], changed: ReadonlySet<string> | null, emptyText: string): ExistingSection {
  if (topics.length === 0) return { text: emptyText, full: [], index: [] };
  const fullTopics = changed ? topics.filter((t) => changed.has(t.id)) : [...topics];
  const indexTopics = changed ? topics.filter((t) => !changed.has(t.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : [];
  const fullText = fullTopics.map((t) => `### ${t.id} — ${t.title}\nSummary: ${t.summary}\n\n${t.body}`).join("\n\n---\n\n");
  const indexText = indexTopics.length ? `${INDEX_HEADER}${indexTopics.map(indexLine).join("\n")}` : "";
  const text = fullText && indexText ? `${fullText}\n\n---\n\n${indexText}` : fullText || indexText;
  return { text, full: fullTopics.map((t) => t.id), index: indexTopics.map((t) => t.id) };
}

export interface ConsolidateState {
  at: string;
  hashes: Record<string, string>;
}

export function consolidateStatePath(den: string): string {
  return join(den, "memory", "consolidate-state.json");
}

/** sha256 over every field of the topic (frontmatter and body), keys sorted. */
export function topicHash(topic: object): string {
  const entries = Object.entries(topic).filter(([k, v]) => k !== "filename" && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/** The marker of the last successful consolidation, or null (missing or unreadable: every topic goes in full). */
export function readConsolidateState(den: string): ConsolidateState | null {
  const file = consolidateStatePath(den);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as ConsolidateState;
    if (raw && typeof raw.at === "string" && raw.hashes && typeof raw.hashes === "object") return raw;
  } catch {
    /* unreadable marker = no marker */
  }
  return null;
}

/** Write the marker, atomically, from the topic state after a successful run. */
export async function writeConsolidateState(den: string, topics: readonly (SectionTopic & object)[], now: Date = new Date()): Promise<void> {
  await mkdir(join(den, "memory"), { recursive: true });
  const hashes: Record<string, string> = {};
  for (const t of topics) hashes[t.id] = topicHash(t);
  const state: ConsolidateState = { at: now.toISOString(), hashes };
  await writeFileAtomic(consolidateStatePath(den), `${JSON.stringify(state, null, 2)}\n`);
}

/** Ids that changed since the marker: not in it, or a different hash. `null` when there is no marker (send everything). */
export function changedSince(state: ConsolidateState | null, topics: readonly (SectionTopic & object)[]): Set<string> | null {
  if (!state) return null;
  return new Set(topics.filter((t) => state.hashes[t.id] !== topicHash(t)).map((t) => t.id));
}

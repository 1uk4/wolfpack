import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../pool/atomic-write.js";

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
  const firstBody = t.body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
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

/** One scope's marker: the topic hashes after its last successful run. */
export interface ConsolidateState {
  at: string;
  hashes: Record<string, string>;
  /** Consecutive runs whose batch was kept because a write aimed at a topic the model never saw in full. Absent = 0. */
  blindDrops?: number;
  /** The topics those writes aimed at: the next run sends them in full. */
  aimed?: string[];
}

/** The marker file: one ConsolidateState per scope ("den" for the legacy pool to den path, "session:<id>" for a session's topics). */
interface ConsolidateFile {
  scopes: Record<string, ConsolidateState>;
}

export function consolidateStatePath(den: string): string {
  return join(den, "memory", "consolidate-state.json");
}

/** JSON with object keys sorted at every depth, so equal topics always hash equal. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const parts = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${stableJson(x)}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** sha256 over every field of the topic (frontmatter and body), keys sorted at every depth. */
export function topicHash(topic: object): string {
  const { filename: _filename, ...rest } = topic as Record<string, unknown>;
  return createHash("sha256").update(stableJson(rest)).digest("hex");
}

function readFileState(den: string): ConsolidateFile | null {
  const file = consolidateStatePath(den);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as ConsolidateFile;
    if (raw && raw.scopes && typeof raw.scopes === "object") return raw;
  } catch {
    /* unreadable marker = no marker */
  }
  return null;
}

/**
 * The marker of one scope's last successful consolidation, or null (missing, unreadable, or never run in this
 * scope: every topic goes in full). The scope is required: a marker of another scope never stands in for it.
 */
export function readConsolidateState(den: string, scope: string): ConsolidateState | null {
  const st = readFileState(den)?.scopes[scope];
  if (!(st && typeof st.at === "string" && st.hashes && typeof st.hashes === "object")) return null;
  // A hand-edited or damaged blind-drop field reads as absent; the marker itself stays good.
  const { blindDrops, aimed, ...rest } = st;
  return {
    ...rest,
    ...(typeof blindDrops === "number" && Number.isInteger(blindDrops) && blindDrops >= 0 ? { blindDrops } : {}),
    ...(Array.isArray(aimed) && aimed.every((a) => typeof a === "string") ? { aimed } : {}),
  };
}

/** Write one scope's marker, atomically, from the topic state after a successful run. Other scopes' markers stay. */
export async function writeConsolidateState(den: string, topics: readonly (SectionTopic & object)[], scope = "den", now: Date = new Date()): Promise<void> {
  await mkdir(join(den, "memory"), { recursive: true });
  const hashes: Record<string, string> = {};
  for (const t of topics) hashes[t.id] = topicHash(t);
  const file: ConsolidateFile = { scopes: { ...(readFileState(den)?.scopes ?? {}), [scope]: { at: now.toISOString(), hashes } } };
  await writeFileAtomic(consolidateStatePath(den), `${JSON.stringify(file, null, 2)}\n`);
}

/**
 * Record a blind drop in one scope's marker: the count of consecutive drops and the topic ids the model aimed at.
 * The hashes stay, so the next run's changed set is unchanged. No marker for the scope = nothing to record (every
 * topic went in full, so no write could be blind). A successful writeConsolidateState resets both fields.
 */
export async function recordBlindDrop(den: string, scope: string, blindDrops: number, aimed: readonly string[]): Promise<void> {
  const file = readFileState(den);
  const st = file?.scopes[scope];
  if (!file || !st) return;
  file.scopes[scope] = { ...st, blindDrops, aimed: [...aimed] };
  await writeFileAtomic(consolidateStatePath(den), `${JSON.stringify(file, null, 2)}\n`);
}

/** Ids that changed since the marker: not in it, or a different hash. `null` when there is no marker (send everything). */
export function changedSince(state: ConsolidateState | null, topics: readonly (SectionTopic & object)[]): Set<string> | null {
  if (!state) return null;
  return new Set(topics.filter((t) => state.hashes[t.id] !== topicHash(t)).map((t) => t.id));
}

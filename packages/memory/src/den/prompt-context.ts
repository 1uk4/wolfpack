/**
 * Prompt context rendering — shared functions for injecting memory context
 * into the system prompt. Used by both Pi-CLI and Pi-durable extensions.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { keyEntryLines } from "./key-entries.js";
import { denTopicsDir } from "./den.js";
import { denLayout } from "./layout.js";
import type { KbRoots } from "@wolfpack/kb-core";
import { readPromoteState } from "../pool/promote-state.js";
import { denTopicStates, describeStatus, type DenTopicState, type DenTopicStatus } from "./den-reconcile.js";

/**
 * The first line of the den topics section. A legacy den names its one folder; a focus den names its three places
 * (a folder per workspace, pack, inbox), with the topic lines carrying their paths from the den root.
 */
export function denContextIntro(wolfName: string, count: number | string, den: string, focus: boolean): string {
  const where = focus ? `${den}/ (<workspace>/topics/, pack/topics/, inbox/)` : `${denTopicsDir(den)}/`;
  return `Wolf ${wolfName}'s den topics not yet in the shared KB (${count}), in ${where}:`;
}

/**
 * Render den topics context for system prompt injection.
 *
 * Lists only den topics the KB has NOT absorbed yet (see den-reconcile.ts);
 * everything else is reachable through kb_access. Returns null when nothing is
 * pending, so the section is omitted. Without KB roots every topic is pending.
 */
export function renderDenContext(wolfDen: string, wolfName: string, kbRoots?: KbRoots): string | null {
  try {
    const pending = denTopicStates(wolfDen, kbRoots, wolfName).filter(
      (s): s is DenTopicState & { status: Exclude<DenTopicStatus, { kind: "absorbed" }> } => s.status.kind !== "absorbed",
    );
    if (pending.length === 0) return null;

    const focus = denLayout(wolfDen) === "focus";
    return [
      denContextIntro(wolfName, pending.length, wolfDen, focus),
      ...pending.map(
        ({ topic, status }) =>
          `- ${focus ? relative(wolfDen, topic.filePath) : basename(topic.filePath)} [${describeStatus(status)}] -- ${topic.summary || "(no summary)"}`,
      ),
      "Read a topic file when you need its details. Everything else lives in the KB.",
    ].join("\n");
  } catch {
    return null;
  }
}

/**
 * Resume context: the KB entries of topics that were retired from the den, so an old thread still finds what its
 * notes became. `resolveEntry` follows aliases (null = dead link, dropped); `readEntry` gives title and summary.
 * Both are injected so memory imports no KB internals. Null when there is nothing to list.
 */
export function renderRetiredContext(
  wolfDen: string,
  deps: { resolveEntry: (id: string) => string | null; readEntry: (id: string) => { title: string; summary: string } | null },
): string | null {
  try {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const st of Object.values(readPromoteState(wolfDen).topics)) {
      if (!st.retiredAt || !st.receipt || st.receipt.outcome === "reject") continue;
      for (const raw of st.receipt.entryIds) {
        const id = deps.resolveEntry(raw);
        if (!id || seen.has(id)) continue;
        const e = deps.readEntry(id);
        if (!e) continue;
        seen.add(id);
        lines.push(`- ${e.title} (${id}): ${e.summary}`);
      }
    }
    if (lines.length === 0) return null;
    return ["Notes this wolf kept locally were moved into the shared KB (read them with kb_read):", ...lines].join("\n");
  } catch {
    return null;
  }
}

type DigestNode = { title?: string; summary?: string; entryIds?: string[]; children?: DigestNode[] };

/** Entries in a section and all its descendants. */
function subtreeEntries(s: DigestNode): number {
  return (s.entryIds?.length ?? 0) + (s.children ?? []).reduce((n, c) => n + subtreeEntries(c), 0);
}

/** Indented section tree: `- Title (N) — summary`, one line per section. */
function renderSectionTree(secs: DigestNode[], depth: number): string {
  let result = "";
  for (const s of secs) {
    const title = (s.title ?? "").replace(/^#+\s*/, "").trim();
    if (!title) continue;
    const summary = (s.summary ?? "").trim();
    result += `\n${"  ".repeat(depth + 1)}- ${title} (${subtreeEntries(s)})${summary ? " — " + summary : ""}`;
    if (s.children?.length) result += renderSectionTree(s.children, depth + 1);
  }
  return result;
}

/**
 * Render KB access context for system prompt injection.
 * Lists subscribed domains with entry counts and the librarian's full section tree
 * (title, entry count, summary per section) from each domain's _digest.json.
 *
 * @param kbBase - Path to knowledge base root
 * @param subscribedDomains - Domain names the wolf is subscribed to (empty = show all)
 */
export function renderKbAccess(
  kbBase: string | undefined,
  subscribedDomains: string[],
  /** Per-session key-entry lines by domain: the first render fills it, later renders reuse it so the block stays byte-stable. */
  keyFreeze?: Map<string, string[]>,
): string | null {
  if (!kbBase) return null;

  try {
    const domainsRoot = join(kbBase, "domains");
    if (!existsSync(domainsRoot)) return null;

    // Get domain names - filter by subscription if provided, otherwise show all
    let names: string[];
    if (subscribedDomains.length > 0) {
      names = subscribedDomains.filter((name) => existsSync(join(domainsRoot, name))).sort();
    } else {
      names = readdirSync(domainsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => d.name)
        .sort();
    }

    if (names.length === 0) return null;

    const domainOutlines = names.map((name) => {
      const domainDir = join(domainsRoot, name);

      // Count entries
      let entries = 0;
      try {
        const entriesDir = join(domainDir, "entries");
        if (existsSync(entriesDir)) {
          entries = readdirSync(entriesDir).filter((f) => f.endsWith(".md")).length;
        }
      } catch {
        /* no entries dir */
      }

      // Build section tree from digest for wolf navigation
      let sectionTree = "";
      try {
        const digestPath = join(domainDir, "_digest.json");
        if (existsSync(digestPath)) {
          const digest = JSON.parse(readFileSync(digestPath, "utf-8"));
          sectionTree = renderSectionTree(digest.sections ?? [], 0);
        }
      } catch {
        /* no digest */
      }

      const sectionStr = sectionTree ? ":" + sectionTree : "";
      let key = keyFreeze?.get(name);
      if (!key) {
        key = keyEntryLines(join(domainDir, "entries"));
        keyFreeze?.set(name, key);
      }
      const keyStr = key.length ? `\n  Key entries:\n${key.map((l) => "  " + l).join("\n")}` : "";
      return `- ${name} (${entries} entries)${sectionStr}${keyStr}`;
    });

    return [
      `You have access to ${names.length} shared knowledge domain(s):`,
      ...domainOutlines,
      `(N) = entries in that section.`,
      `Use kb_map(domain, section) to browse a section, kb_search(query) to find entries,`,
      `and kb_read(id) to read one on demand.`,
      `Trust entries (authority: curated).`,
    ].join("\n");
  } catch {
    return null;
  }
}

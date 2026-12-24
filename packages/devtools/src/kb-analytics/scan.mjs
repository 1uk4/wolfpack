// Deterministic (no LLM) scan of one wolf session database: KB tool calls, file reads of the KB
// mirror, search follow-up, injected context blocks and correction candidates.
import { DatabaseSync } from "node:sqlite";

export const CORRECTION_PATTERNS = [
  ["i-told-you", /\bI told you\b/i],
  ["we-decided", /\bwe decided\b/i],
  ["never", /(?:(?:^|[.!?]\s+|\n)|\b(?:you|please|I said)\s+)never\b/i],
  ["dont", /(?:(?:^|[.!?]\s+|\n)|\b(?:you|please|I said)\s+)don'?t\b/i],
  ["again", /\bagain\b/i],
  ["not-what-i", /\bnot what I\b/i],
  ["wrong", /\bwrong\b/i],
  ["no-comma", /(^|\s)no,/i],
];
const SECTIONS = ["kb_access", "wolf_memory", "wolf_memory_retired"];
const KB_TOOLS = ["kb_search", "kb_read", "kb_map"];
const ENTRY_RE = /\/domains\/([\w-]+)\/entries\/(kb-[\w]+-[\w]+)\.md/g;
const FLAT_RE = /(kb-[a-z]+-[A-Za-z0-9]{7})\.md/g;
const STALE_RE = /kb-mirror\/(?!domains\/)([\w-]+)\//;
const SEARCH_CMD = /(^|[\s|;&(])(grep|rg|egrep|ag|find)\s/;

/** ISO week label (YYYY-Www) of a ms timestamp. */
export function isoWeek(ms) {
  if (!Number.isFinite(ms)) return "unknown";
  const d = new Date(ms);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - start) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** "id | title | summary" lines of a kb_search result, in rank order. */
export function parseSearchResults(text) {
  const ids = [];
  for (const line of String(text).split("\n")) {
    const m = /^(kb-[\w]+-[\w]+) \| /.exec(line);
    if (m) ids.push(m[1]);
  }
  return ids;
}

/** Classify a built-in tool call touching the KB mirror. A grep/rg/find is one search, not N reads. */
export function classifyFileAccess(toolName, args) {
  const text = typeof args === "string" ? args : JSON.stringify(args ?? {});
  const stale = STALE_RE.test(text) && !/kb-mirror\/domains\//.test(text);
  const entries = new Set();
  for (const m of text.matchAll(ENTRY_RE)) entries.add(m[2]);
  const touches = entries.size > 0 || /\/domains\/[\w-]+\/entries\b/.test(text) || /kb-mirror\//.test(text);
  if (!touches) return null;
  const cmd = typeof args === "object" && args ? (args.command ?? args.cmd ?? "") : "";
  const isSearch = toolName === "grep" || toolName === "find" || toolName === "ls" || SEARCH_CMD.test(String(cmd));
  if (isSearch) return { kind: "search", layout: stale ? "stale" : "domains", entries: [] };
  for (const m of text.matchAll(FLAT_RE)) entries.add(m[1]);
  return { kind: "read", layout: stale ? "stale" : "domains", entries: [...entries] };
}

const INJECTED_LINE =
  /^\s*(Context update:|Task update:|\[delivery |\[thread-message|Sub-agent "|Report from work-|The user submitted your|If more work remains)/;

/** Owner-authored text: harness-injected tag blocks and notice lines removed. */
export function ownerText(text) {
  let t = String(text);
  for (let prev = ""; prev !== t;) {
    prev = t;
    t = t.replace(/<([A-Za-z_][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, "");
  }
  return t
    .split("\n")
    .filter((l) => !INJECTED_LINE.test(l))
    .join("\n")
    .trim();
}

/** Names of the fixed correction patterns the text matches. */
export function matchCorrections(text) {
  return CORRECTION_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

const bump = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((p) => p?.type === "text")
          .map((p) => p.text)
          .join("\n")
      : "";

export function scanSession({ label, path }) {
  const db = new DatabaseSync(`file:${path}?mode=ro&immutable=1`, { readOnly: true });
  const owner = new Map();
  for (const r of db.prepare("select id, owner_conversation_id o from conversations").iterate()) owner.set(r.id, r.o);
  const out = {
    label,
    conversations: owner.size,
    subConversations: [...owner.values()].filter((o) => o != null).length,
    tools: { main: {}, sub: {} },
    toolsByWeek: {},
    fileAccess: {},
    readIds: {},
    searches: { total: 0, zero: 0, followedByRead: 0, rankHist: {}, researchWithin5: 0, byWeek: {} },
    injected: {},
    injectedByWeek: {},
    corrections: { rawIds: 0, rawByPattern: {}, byWeek: {}, byPattern: {}, ids: [], snippets: [] },
  };
  let conv = null;
  let calls = new Map();
  let seq = 0;
  let lastTs = NaN;
  let pending = [];
  let prevSearchSeq = -Infinity;
  const mark = (id) => bump(out.readIds, id);
  const sel = db.prepare("select id, conversation_id c, record from entries order by conversation_id, id");
  for (const row of sel.iterate()) {
    const rec = row.record;
    if (!/"role":"toolResult"|"pi\.user"|"sections"|"type":"toolCall"/.test(rec)) continue;
    if (row.c !== conv) {
      conv = row.c;
      calls = new Map();
      seq = 0;
      pending = [];
      prevSearchSeq = -Infinity;
      lastTs = NaN;
    }
    let j;
    try {
      j = JSON.parse(rec);
    } catch {
      continue;
    }
    const sub = owner.get(conv) != null;
    const chan = sub ? "sub" : "main";
    for (const m of j.model ?? []) {
      if (Number.isFinite(m.timestamp)) lastTs = m.timestamp;
      const week = isoWeek(lastTs);
      if (m.role === "assistant" && Array.isArray(m.content)) {
        for (const p of m.content) if (p?.type === "toolCall") calls.set(p.id, { name: p.name, args: p.arguments });
      } else if (m.role === "system" && m.sections) {
        for (const s of SECTIONS) {
          const t = m.sections[s];
          if (typeof t !== "string") continue;
          const a = (out.injected[s] ??= { n: 0, chars: 0 });
          a.n++;
          a.chars += t.length;
          const w = ((out.injectedByWeek[week] ??= {})[s] ??= { n: 0, chars: 0 });
          w.n++;
          w.chars += t.length;
        }
      } else if (m.role === "user" && j.kind === "pi.user" && !sub) {
        const rawText = textOf(m.content);
        const rawHit = matchCorrections(rawText);
        if (rawHit.length) {
          out.corrections.rawIds++;
          for (const h of rawHit) bump(out.corrections.rawByPattern, h);
        }
        const text = ownerText(rawText);
        const hit = matchCorrections(text);
        if (hit.length) {
          bump(out.corrections.byWeek, week);
          for (const h of hit) bump(out.corrections.byPattern, h);
          out.corrections.ids.push(`${conv}:${j.id}`);
          out.corrections.snippets.push({ id: `${conv}:${j.id}`, week, patterns: hit, text: text.replace(/\s+/g, " ").slice(0, 160) });
        }
      } else if (m.role === "toolResult") {
        seq++;
        const call = calls.get(m.toolCallId);
        const text = textOf(m.content);
        if (KB_TOOLS.includes(m.toolName)) {
          bump(out.tools[chan], m.toolName);
          bump((out.toolsByWeek[week] ??= {}), m.toolName);
          if (m.toolName === "kb_search") {
            const ids = parseSearchResults(text);
            const s = out.searches;
            s.total++;
            bump(s.byWeek, week);
            if (!ids.length) s.zero++;
            if (seq - prevSearchSeq <= 5) s.researchWithin5++;
            prevSearchSeq = seq;
            pending.push({ ids, opened: false });
          } else if (m.toolName === "kb_read") {
            const id = /^id: (kb-[\w]+-[\w]+)/m.exec(text)?.[1] ?? call?.args?.id;
            if (typeof id === "string") {
              mark(id);
              for (let i = pending.length - 1; i >= 0; i--) {
                const r = pending[i].ids.indexOf(id);
                if (r >= 0) {
                  if (!pending[i].opened) {
                    pending[i].opened = true;
                    out.searches.followedByRead++;
                    bump(out.searches.rankHist, r + 1);
                  }
                  break;
                }
              }
            }
          }
        } else if (call) {
          const f = classifyFileAccess(m.toolName, call.args);
          if (f) {
            bump(out.fileAccess, `${chan}.${f.kind}.${f.layout}`);
            for (const id of f.entries) mark(id);
          }
        }
      }
    }
  }
  db.close();
  return out;
}

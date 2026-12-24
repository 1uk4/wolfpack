// KB stock (entries per domain/section/kind, sizes, duplicates, never-read) and ledger/den funnel.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isoWeek } from "./scan.mjs";

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0);
const tokens = (t) =>
  new Set(
    String(t)
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [],
  );
const jaccard = (a, b) => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return a.size + b.size - i === 0 ? 0 : i / (a.size + b.size - i);
};

function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  const o = {};
  for (const l of (m?.[1] ?? "").split("\n")) {
    const k = /^([a-z]+): ?(.*)$/.exec(l);
    if (k) o[k[1]] = k[2].replace(/^"|"$/g, "");
  }
  return o;
}

/** entry id -> top-level section title, from <domain>/_digest.json (section tree with entryIds). */
function sectionMap(kbDir, domain) {
  const map = new Map();
  const p = join(kbDir, domain, "_digest.json");
  if (!existsSync(p)) return map;
  const walk = (nodes, top) => {
    for (const n of nodes ?? []) {
      const t = top ?? n.title;
      for (const id of n.entryIds ?? []) map.set(id, `${domain}/${t}`);
      walk(n.children, t);
    }
  };
  walk(JSON.parse(readFileSync(p, "utf8")).sections, null);
  return map;
}

/** @param {string} kbDir @param {Record<string, number>} readIds @param {any} usage */
export function kbStock(kbDir, readIds, usage) {
  const entries = [];
  for (const d of readdirSync(kbDir)) {
    const dir = join(kbDir, d, "entries");
    if (!existsSync(dir)) continue;
    const secs = sectionMap(kbDir, d);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".md"))) {
      const text = readFileSync(join(dir, f), "utf8");
      const fm = frontmatter(text);
      entries.push({
        id: fm.id ?? f.slice(0, -3),
        domain: d,
        title: fm.title ?? "",
        kind: fm.kind ?? "?",
        section: secs.get(fm.id ?? f.slice(0, -3)) ?? `${d}/(unplaced)`,
        created: fm.created ?? "",
        version: fm.version,
        size: statSync(join(dir, f)).size,
      });
    }
  }
  const count = (key) => {
    const o = {};
    for (const e of entries) o[e[key]] = (o[e[key]] ?? 0) + 1;
    return o;
  };
  const sizes = entries.map((e) => e.size).sort((a, b) => a - b);
  const createdByMonth = {};
  for (const e of entries) createdByMonth[e.created.slice(0, 7) || "?"] = (createdByMonth[e.created.slice(0, 7) || "?"] ?? 0) + 1;
  const tk = entries.map((e) => tokens(e.title));
  const dups = [];
  for (let i = 0; i < entries.length; i++)
    for (let k = i + 1; k < entries.length; k++) if (jaccard(tk[i], tk[k]) >= 0.6) dups.push([entries[i].id, entries[k].id]);
  const neverSet = new Set(entries.filter((e) => !readIds[e.id] && !(usage?.entries?.[e.id]?.reads > 0)));
  const never = [...neverSet];
  const sections = {};
  for (const e of entries) {
    const s = (sections[e.section] ??= { entries: 0, reads: 0, neverRead: 0 });
    s.entries++;
    s.reads += readIds[e.id] ?? 0;
    if (neverSet.has(e)) s.neverRead++;
  }
  for (const s of Object.values(sections)) s.neverReadShare = Math.round((s.neverRead / s.entries) * 1000) / 1000;
  return {
    total: entries.length,
    sections,
    byDomain: count("domain"),
    byKind: count("kind"),
    sizeBytes: { p50: pct(sizes, 0.5), p90: pct(sizes, 0.9), max: sizes.at(-1) ?? 0 },
    createdByMonth,
    withVersionField: entries.filter((e) => e.version !== undefined).length,
    duplicateTitlePairs: dups.length,
    duplicateTitleSample: dups.slice(0, 20),
    neverRead: never.length,
    neverReadByDomain: never.reduce((o, e) => ((o[e.domain] = (o[e.domain] ?? 0) + 1), o), {}),
  };
}

/** JSONL rows of a ledger file; unparseable lines are skipped and counted in bad.n. */
const lines = (p, bad) => {
  if (!existsSync(p)) return [];
  const rows = [];
  for (const l of readFileSync(p, "utf8").split("\n")) {
    if (!l) continue;
    try {
      rows.push(JSON.parse(l));
    } catch {
      bad.n++;
    }
  }
  return rows;
};

export function ledgerFunnel(ledgerDir) {
  const wk = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);
  const bad = { n: 0 };
  const curator = { byWeek: {}, total: {} };
  const retirements = { total: 0, byWeek: {} };
  for (const e of lines(join(ledgerDir, "events.jsonl"), bad)) {
    const w = isoWeek(Date.parse(e.at));
    if (e.t === "decision") {
      wk(curator.total, e.outcome);
      wk((curator.byWeek[w] ??= {}), e.outcome);
    } else if (e.t === "sections_replaced") {
      wk(curator.total, "split");
      wk((curator.byWeek[w] ??= {}), "split");
    } else if (e.t === "entry_retired") {
      retirements.total++;
      wk(retirements.byWeek, w);
    }
  }
  const activity = {};
  for (const f of readdirSync(ledgerDir).filter((x) => /^activity-.*\.jsonl$/.test(x)))
    for (const e of lines(join(ledgerDir, f), bad)) {
      const key = `${e.actor?.wolf ?? e.actor?.kind ?? "?"}`;
      const w = isoWeek(e.ts);
      wk(((activity[e.verb] ??= {})[key] ??= {}), w);
    }
  const usagePath = join(ledgerDir, "kb-usage.json");
  const usage = existsSync(usagePath) ? JSON.parse(readFileSync(usagePath, "utf8")) : null;
  return { curator, retirements, activity, usage, badLines: bad.n };
}

// assessTopic returns only a free-text `reason` (no codes), so lint codes are recovered by matching
// its wording. Coupled to packages/kb-core/src/topic-quality.ts; denFunnel's test fails if it drifts.
const CODES = [
  ["dated-title", /dated\/log-style title/],
  ["dated-heading", /dated heading/],
  ["date-label", /date\/session label/],
  ["session-heading", /session heading/],
  ["iso-timestamp", /ISO timestamp/],
  ["session-phrase", /session-relative/],
  ["commit-hash", /commit-hash/],
  ["past-bullets", /past-tense actions/],
];

/** @param {string} denDir @param {((t: any) => {promotable: boolean, reason: string}) | null} assessTopic */
export async function denFunnel(denDir, assessTopic) {
  const dirs = {
    memory: join(denDir, "memory", "items"),
    archive: join(denDir, "memory", "archive"),
    inbox: join(denDir, "inbox"),
    held: join(denDir, "held"),
  };
  const topics = {};
  const held = { notPromotable: 0, byCode: {} };
  for (const [name, dir] of Object.entries(dirs)) {
    const fs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
    topics[name] = fs.length;
    if (!assessTopic || name === "archive") continue;
    for (const f of fs) {
      const text = readFileSync(join(dir, f), "utf8");
      const fm = frontmatter(text);
      const r = assessTopic({ title: fm.title, summary: fm.summary, body: text.replace(/^---\n[\s\S]*?\n---\n?/, "") });
      if (r.promotable) continue;
      held.notPromotable++;
      for (const [code, re] of CODES) if (re.test(r.reason)) held.byCode[code] = (held.byCode[code] ?? 0) + 1;
    }
  }
  return { topics, held };
}

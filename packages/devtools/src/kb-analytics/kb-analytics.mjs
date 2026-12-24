#!/usr/bin/env node
// KB baseline report: node kb-analytics.mjs --session label=path... --ledger dir --kb dir [--den dir] --out dir
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scanSession } from "./scan.mjs";
import { kbStock, ledgerFunnel, denFunnel } from "./kb-stock.mjs";

export function parseArgs(argv) {
  const a = { session: [] };
  const single = ["ledger", "kb", "den", "out"];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].startsWith("--") ? argv[i].slice(2) : null;
    if (key !== "session" && !single.includes(key)) throw new Error(`unexpected argument: ${argv[i]}`);
    const vals = [];
    while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) vals.push(argv[++i]);
    if (!vals.length) throw new Error(`--${key} needs a value`);
    if (key === "session") {
      for (const v of vals) if (!/^[^=]+=.+/.test(v)) throw new Error(`--session expects label=path, got: ${v}`);
      a.session.push(...vals);
    } else if (vals.length > 1) throw new Error(`--${key} takes one value`);
    else a[key] = vals[0];
  }
  for (const k of ["kb", "den"]) {
    if (a.out && a[k] && (resolve(a.out) + sep).startsWith(resolve(a[k]) + sep)) throw new Error(`--out must not be inside --${k}`);
  }
  return a;
}

async function loadAssess() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return (await import(pathToFileURL(join(here, "../../../kb-core/src/topic-quality.ts")).href)).assessTopic;
  } catch {
    return null; // reported as "lint unavailable"
  }
}

export async function buildReport(args) {
  const sessions = args.session.map((s) => {
    const i = s.indexOf("=");
    return scanSession({ label: s.slice(0, i), path: s.slice(i + 1) });
  });
  const assess = args.den ? await loadAssess() : null;
  const ledger = ledgerFunnel(args.ledger);
  const readIds = {};
  for (const s of sessions) for (const [k, n] of Object.entries(s.readIds)) readIds[k] = (readIds[k] ?? 0) + n;
  const top = Object.entries(readIds)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20);
  const { usage, ...ledgerOut } = ledger;
  return {
    generated: new Date().toISOString().slice(0, 10),
    funnel: { ledger: ledgerOut, den: args.den ? { ...(await denFunnel(args.den, assess)), lint: assess ? "ok" : "unavailable" } : null },
    kbStock: kbStock(args.kb, readIds, usage),
    sessions: sessions.map(({ readIds: r, ...s }) => ({ ...s, distinctEntriesRead: Object.keys(r).length })),
    distinctEntriesReadAll: Object.keys(readIds).length,
    topEntries: top,
  };
}

export function toMarkdown(r) {
  const j = (o) => "`" + JSON.stringify(o) + "`";
  const out = [
    `# KB baseline ${r.generated}`,
    "",
    "## 1. Pipeline funnel",
    `- curator outcomes: ${j(r.funnel.ledger.curator.total)}`,
    `- unparseable ledger lines skipped: ${r.funnel.ledger.badLines}`,
    `- retirements: ${r.funnel.ledger.retirements.total}`,
    `- activity verb totals by wolf: ${j(Object.fromEntries(Object.entries(r.funnel.ledger.activity).map(([v, w]) => [v, Object.fromEntries(Object.entries(w).map(([k, wk]) => [k, Object.values(wk).reduce((a, b) => a + b, 0)]))])))}`,
  ];
  if (r.funnel.den)
    out.push(`- den topics: ${j(r.funnel.den.topics)}; failing quality lint: ${r.funnel.den.lint === "ok" ? j(r.funnel.den.held) : "lint unavailable"}`);
  const wkTable = (title, byWeek, cols) => {
    const weeks = Object.keys(byWeek).sort();
    return [
      "",
      `### ${title}`,
      `| week | ${cols.join(" | ")} |`,
      `|---|${cols.map(() => "---").join("|")}|`,
      ...weeks.map(
        (w) => `| ${w} | ${cols.map((c) => (typeof byWeek[w] === "number" ? (c === "count" ? byWeek[w] : "") : (byWeek[w][c] ?? 0))).join(" | ")} |`,
      ),
    ];
  };
  const cur = r.funnel.ledger.curator;
  out.push(...wkTable("Curator outcomes per week", cur.byWeek, ["create", "merge", "split", "unchanged", "parked"]));
  out.push(...wkTable("Retirements per week", r.funnel.ledger.retirements.byWeek, ["count"]));
  const secs = Object.entries(r.kbStock.sections);
  out.push(
    "",
    "### Sections: reads and never-read share",
    "| section | entries | reads | never read | share |",
    "|---|---|---|---|---|",
    ...secs.sort((a, b) => b[1].reads - a[1].reads).map(([n, s]) => `| ${n} | ${s.entries} | ${s.reads} | ${s.neverRead} | ${s.neverReadShare} |`),
  );
  out.push("", "## 2. KB stock", j({ ...r.kbStock, sections: undefined, duplicateTitleSample: undefined }), "", "## 3-6. Per wolf");
  for (const s of r.sessions) {
    out.push(
      `### ${s.label}`,
      `- conversations ${s.conversations} (sub-agent ${s.subConversations}); distinct entries read ${s.distinctEntriesRead}; failed kb_read ${s.readsFailed}`,
      `- kb tool calls: ${j(s.tools)}`,
      `- file access: ${j(s.fileAccess)}`,
      `- searches: ${j({ ...s.searches, byWeek: undefined })}`,
      `- injected blocks (n, chars): ${j(s.injected)}`,
      `- correction candidates: ${s.corrections.ids.length} (before owner-only filter ${s.corrections.rawIds}) ${j(s.corrections.byPattern)}`,
    );
  }
  out.push("", "## Top 20 entries read", ...r.topEntries.map(([id, n]) => `- ${id}: ${n}`), "", "Per-week breakdowns are in the JSON.");
  return out.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (!args.session.length || !args.ledger || !args.kb || !args.out) {
    console.error("usage: --session label=path... --ledger dir --kb dir [--den dir] --out dir");
    process.exit(2);
  }
  const report = await buildReport(args);
  mkdirSync(args.out, { recursive: true, mode: 0o700 });
  const snippets = report.sessions.flatMap((s) => s.corrections.snippets.map((x) => ({ wolf: s.label, ...x })));
  for (const s of report.sessions) s.corrections.snippets = undefined;
  writeFileSync(join(args.out, `kb-baseline-${report.generated}.json`), JSON.stringify(report, null, 1), { mode: 0o600 });
  writeFileSync(join(args.out, `kb-baseline-${report.generated}.md`), toMarkdown(report), { mode: 0o600 });
  writeFileSync(join(args.out, `corrections-local-only-${report.generated}.json`), JSON.stringify(snippets, null, 1), { mode: 0o600 });
  console.log(join(args.out, `kb-baseline-${report.generated}.md`));
}

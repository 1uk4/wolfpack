/**
 * Builds the private cases file from a wolf home (read only), taking every user prompt from the production code path.
 *
 *   build.js --wolf-home <dir> --out <file outside the repo>
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { produceEntry } from "@wolfpack/kb-curate/librarian";
import {
  appendWorkLog,
  buildDomainContext,
  chunkSerialized,
  compactRecord,
  consolidateWorkRecords,
  distillTaskToFeature,
  distillTopic,
  extractRecord,
  graduationDistillInput,
  observe,
  placeDir,
  serializeBranchEntries,
  tidyRecord,
  withoutRecord,
  writeLayoutMarker,
  type WorkRecordStore,
} from "@wolfpack/memory";
import { buildConsolidationPrompt } from "@wolfpack/memory/consolidation";
import { capture, type Captured } from "./capture.js";
import { outsideRepo } from "./paths.js";
import { baseSystem, type EvalCase } from "./runner.js";

const { values: v } = parseArgs({ options: { "wolf-home": { type: "string" }, out: { type: "string" } } });
if (!v["wolf-home"] || !v.out) throw new Error("usage: build --wolf-home <dir> --out <file>");
const home = v["wolf-home"];
const out = outsideRepo(v.out, home);
const den = join(home, "den");

const DOUBT = /\b(likely|probably|untested|not tested|reported|unverified|not checked|suspect\w*|might|appears|unclear|not confirmed)\b/gi;
const score = (t: string) => t.match(DOUBT)?.length ?? 0;
const byDoubt = <T>(xs: T[], text: (x: T) => string, id: (x: T) => string): T[] =>
  [...xs].sort((a, b) => score(text(b)) - score(text(a)) || id(a).localeCompare(id(b)));
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const files = (dir: string, end: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(end))
        .sort()
        .map((f) => join(dir, f))
    : [];
const jsonl = (file: string): any[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });

const cases: EvalCase[] = [];
function add(id: string, prompt: string, got: Captured, content: string, existing?: string): void {
  const base = baseSystem(prompt);
  if (!got.system.startsWith(base)) throw new Error(`${id}: the production system text does not start with the shipped one`);
  const suffix = got.system.slice(base.length);
  cases.push({ id, prompt, input: got.prompt, content, ...(suffix ? { suffix } : {}), ...(existing ? { existing } : {}) });
}

const wolf = parse(readFileSync(join(home, "wolf.yaml"), "utf8")) as { workspaces?: string[] };
const domains = wolf.workspaces ?? [];
const domainContext = domains.length > 1 ? buildDomainContext(domains) : "";

const chunks = files(join(home, "agent", "sessions"), ".jsonl").flatMap((f) =>
  chunkSerialized(serializeBranchEntries(jsonl(f), { tools: true })).filter((c) => c.text.length > 3000 && c.text.length < 24_000),
);
const chunk = byDoubt(
  chunks,
  (c) => c.text,
  (c) => c.id,
)[0];
if (chunk) {
  add(`observer-${chunk.id}`, "observer", await capture((engine) => observe({ engine, chunkText: chunk.text, domainContext })), chunk.text);
}

const topics = new Map<string, { file: string; title: string; summary: string }>();
for (const dir of [join(den, "memory", "archive"), placeDir(den, { kind: "legacy" })]) {
  for (const file of files(dir, ".md")) {
    const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
    const field = (k: string) => new RegExp(`^${k}: (.*)$`, "m").exec(front)?.[1]?.trim() ?? "";
    const id = field("id");
    if (id && field("title")) topics.set(id, { file, title: field("title"), summary: field("summary") });
  }
}
const records = byDoubt(
  files(join(den, "kb", "distill"), ".json").map((f) => ({ id: f.slice(f.lastIndexOf("/") + 1, -5), r: json(f) })),
  (x) => x.r.rawBody,
  (x) => x.id,
).filter((x) => topics.has(x.id) && x.r.rawBody.length > 1500 && x.r.rawBody.length < 8000 && x.r.outputs.length);
const lintNothing = { lint: () => [] };

for (const { id, r } of records.slice(0, 5)) {
  const t = topics.get(id)!;
  const input = { id, title: t.title, summary: t.summary, body: r.rawBody, domain: "wolfpack", date: String(r.at).slice(0, 10) };
  add(`distill-${id}`, "distill", await capture((engine) => distillTopic(engine, input, lintNothing)), `${t.title}\n${t.summary}\n${r.rawBody}`);
}

const FILLER = new Set(["from", "with", "into", "that", "this", "wolfpack"]);
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !FILLER.has(w)));
const related = (a: string, b: string) => [...words(a)].filter((w) => words(b).has(w)).length;
const SAME_SUBJECT = 3;
const pool = records.slice(5);
const title = (x: (typeof records)[number]): string => x.r.outputs[0].title;
const merges = pool
  .flatMap((x) => {
    const [best] = records.filter((y) => y.id !== x.id).sort((a, b) => related(title(x), title(b)) - related(title(x), title(a)) || a.id.localeCompare(b.id));
    return best && related(title(x), title(best)) >= SAME_SUBJECT ? [{ ...x, partner: best }] : [];
  })
  .slice(0, 2);
const plain = pool.filter((x) => !merges.some((m) => m.id === x.id)).slice(0, 5 - merges.length);
for (const { id, r, partner } of [...merges, ...plain.map((x) => ({ ...x, partner: undefined }))]) {
  const o = r.outputs[0];
  const e = partner?.r.outputs[0];
  if (e) console.log(`merge: "${o.title}" into "${e.title}"`);
  const existing = e ? `---\nid: kb-wolfpack-eval001\ntitle: ${e.title}\n---\n${e.body}` : undefined;
  const got = await capture((engine) =>
    produceEntry(engine, {
      contribution: { from: "wolf", denTopicId: id, summary: o.summary, body: o.body, sourceUpdated: String(r.at).slice(0, 10) } as never,
      domain: "wolfpack",
      section: "sec-wolfpack-eval" as never,
      placement: "placed" as never,
      resolve: (() => undefined) as never,
      ...(existing ? { entryId: "kb-wolfpack-eval001", existingMarkdown: existing } : {}),
    }),
  );
  add(`produce-${existing ? "merge-" : ""}${id}`, "produce", got, `${o.summary}\n${o.body}`, existing);
}

const cache = files(join(den, "factory", "task-cache"), ".json")
  .map((f) => json(f))
  .filter((d) => d?.task?.id && typeof d.body === "string");
const items = cache.map((d) => ({ ...d.task, body: d.body as string }));
const byId = new Map(items.map((i) => [i.id as string, i]));
const recordText = (body: string) =>
  (extractRecord(body) ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).replace(/^\d\d:\d\d\s+\[[^\]]*\]\s*/, ""))
    .join("\n");
const used = new Set<string>();
const pick = (n: number, ok: (i: (typeof items)[number]) => boolean, text: (i: (typeof items)[number]) => string) => {
  const got = byDoubt(
    items.filter((i) => !used.has(i.id) && ok(i)),
    text,
    (i) => i.id,
  ).slice(0, n);
  got.forEach((i) => used.add(i.id));
  return got;
};
const store: WorkRecordStore = {
  get: async (id) => (byId.get(id) ?? null) as never,
  setRecord: async () => {},
  appendRecord: async () => ({ ok: true }),
};

const tasksOf = (id: string) => items.filter((t) => t.partOf === id);
const rich = (i: (typeof items)[number]) =>
  Number(/^#+ Totals/m.test(i.body)) * 4 + Number(/^## Outcomes/m.test(i.body)) * 2 + Number(tasksOf(i.id).length > 0);
const features = byDoubt(
  items.filter((i) => i.kind === "feature" && recordText(i.body).length > 1200 && i.body.length < 20_000),
  (i) => i.body,
  (i) => i.id,
)
  .sort((a, b) => rich(b) - rich(a))
  .slice(0, 3);
for (const item of features) {
  used.add(item.id);
  const parent = item.partOf ? byId.get(item.partOf) : undefined;
  const all = [item, ...tasksOf(item.id), ...(parent ? [parent] : [])];
  const req = graduationDistillInput({ item: item as never, all: all as never, rawBody: item.body });
  const content = req.graduation.text
    .split("\n")
    .filter((l) => !/^(GRADUATION OF|WORK ID|DONE WHEN|INITIATIVE|PLAN \(|RECORD:|OUTCOMES:|TOTALS|TASKS:|STANDING|FEATURES|###? )/.test(l))
    .join("\n");
  add(`graduation-${item.id}`, "graduation", await capture((engine) => distillTopic(engine, req.distill, lintNothing)), content);
}

const observations = files(join(den, ".memory", "archive"), ".jsonl").flatMap((f) => jsonl(f));
const untagged = observations.filter((o) => !o.work && !o.feature && o.content);
const windows = [];
for (let i = 0; i + 12 <= untagged.length; i += 12) windows.push(untagged.slice(i, i + 12));
const batch = byDoubt(
  windows,
  (w) => w.map((o) => o.content).join(" "),
  (w) => w[0].timestamp,
)[0];
if (batch) {
  const tmp = mkdtempSync(join(tmpdir(), "writing-eval-"));
  try {
    const memoryRoot = join(tmp, "sessions");
    mkdirSync(join(memoryRoot, "s1"), { recursive: true });
    await writeLayoutMarker(tmp, new Date());
    for (const t of [...topics.values()].slice(0, 3)) copyFileSync(t.file, join(memoryRoot, "s1", t.file.slice(t.file.lastIndexOf("/") + 1)));
    const built = buildConsolidationPrompt({
      wolfDen: tmp,
      wolfHome: home,
      sessionTopics: { memoryRoot, sessionId: "s1" } as never,
      observations: batch,
      domainCtx: domainContext,
    });
    add(`consolidate-${batch[0].timestamp.replace(/\W/g, "")}`, "consolidate", built, batch.map((o) => o.content).join("\n"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const obsOf = new Map<string, any[]>();
for (const o of observations) if (o.work && o.content) obsOf.set(o.work, [...(obsOf.get(o.work) ?? []), o]);
const recent = (id: string) => (obsOf.get(id) ?? []).slice(-8).map((o, n) => ({ ...o, id: `e${n}`, work: id, feature: undefined }));
const said = (id: string) =>
  recent(id)
    .map((o) => o.content)
    .join("\n");
const observed = (i: (typeof items)[number]) => recent(i.id).length >= 4 && !i.archived;

for (const item of pick(1, observed, (i) => said(i.id))) {
  const got = await capture((engine) => consolidateWorkRecords({ engine, store, observations: recent(item.id) }));
  add(`workrecord-${item.id}`, "workRecord", got, `${withoutRecord(item.body).slice(0, 3000)}\n${recordText(item.body)}\n${said(item.id)}`);
}
for (const item of pick(1, observed, (i) => said(i.id))) {
  const got = await capture((engine) => appendWorkLog({ engine, store, observations: recent(item.id), src: "wolf" }));
  add(`worklog-${item.id}`, "workLog", got, said(item.id));
}
const lines = (i: (typeof items)[number]) => recordText(i.body).split("\n").filter(Boolean).length;
const distillable = (i: (typeof items)[number]) => lines(i) >= 3 && byId.get(i.partOf)?.kind === "feature" && !byId.get(i.partOf)?.container;
for (const item of pick(1, distillable, (i) => recordText(i.body))) {
  const got = await capture((engine) => distillTaskToFeature({ store, engine, taskId: item.id, src: "wolf" }));
  add(`workdistill-${item.id}`, "workDistill", got, recordText(item.body));
}
const long = (i: (typeof items)[number]) => lines(i) >= 8 && lines(i) <= 60;
for (const item of pick(1, long, (i) => recordText(i.body))) {
  const cap = Math.floor(recordText(item.body).length * 1.2);
  const got = await capture((engine) => compactRecord({ store, engine, id: item.id, cap, src: "wolf" }));
  add(`workcompact-${item.id}`, "workCompact", got, recordText(item.body));
}
for (const item of pick(1, long, (i) => recordText(i.body))) {
  const got = await capture((engine) => tidyRecord({ itemId: item.id, title: item.title, body: item.body, engine, src: "wolf" }));
  add(`worktidy-${item.id}`, "workTidy", got, recordText(item.body));
}

writeFileSync(out, JSON.stringify(cases, null, 1));
const count: Record<string, number> = {};
for (const c of cases) count[c.prompt] = (count[c.prompt] ?? 0) + 1;
console.log(`${cases.length} cases`, count);

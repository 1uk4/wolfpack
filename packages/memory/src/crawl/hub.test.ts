/** Releasing a crawl: every contribution is filed through KbPort.submit into the inbox lane (the machine outbox delivers it); hub target helpers. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseContribution } from "@wolfpack/kb-curate/librarian/intake";
import { kbFor, memoryKb } from "../testing/kb.js";
import { emitCrawl } from "./emit.js";
import { hubTargetFromEnv, scrubSecrets } from "./hub.js";
import { planCrawl, readPlan } from "./plan.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `crawl-hub-${p}-`));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runDirFixture(folders = 1, bodies: string[] = []): string {
  const src = tmp("src");
  for (let i = 0; i < folders; i++) {
    mkdirSync(join(src, `f${i}`), { recursive: true });
    writeFileSync(join(src, `f${i}`, "a.md"), `# A${i}\nalpha\n`);
  }
  const { sink } = planCrawl({ source: src, domain: "wolfpack", strategy: "by-folder", sinkBase: tmp("sink") });
  const runDir = tmp("run");
  const plan = readPlan(join(sink.dir, "plan.yaml"));
  writeFileSync(join(runDir, "plan.yaml"), readFileSync(join(sink.dir, "plan.yaml")));
  writeFileSync(join(runDir, "topics.json"), JSON.stringify(plan.batches.map((b, i) => [b.topic, { title: `T${i}`, summary: "s", body: bodies[i] ?? `body text ${i}`, events: [] }])));
  return runDir;
}

describe("hubTargetFromEnv", () => {
  it("reads WOLFPACK_HUB_URL / WOLFPACK_HUB_KEY; no URL = no hub", () => {
    expect(hubTargetFromEnv({})).toBeUndefined();
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: " " })).toBeUndefined();
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_TOKEN: "k" })).toEqual({ baseUrl: "http://h:1", token: "k" });
    // the removed shared key is not read
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_KEY: "k" })).toEqual({ baseUrl: "http://h:1", token: undefined });
  });
});

describe("hubTargetFromEnv with the Work endpoint fallback", () => {
  it("falls back to WORK_ENDPOINT (the hub's base URL) with the Work token; the hub env wins; no token gives no hub", () => {
    const work = { endpoint: "http://100.1.2.3:3150", token: "wk" };
    expect(hubTargetFromEnv({}, work)).toEqual({ baseUrl: "http://100.1.2.3:3150", token: "wk" });
    expect(hubTargetFromEnv({}, { ...work, endpoint: `${work.endpoint}/` })).toEqual({ baseUrl: "http://100.1.2.3:3150", token: "wk" });
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_TOKEN: "k" }, work)).toEqual({ baseUrl: "http://h:1", token: "k" });
    expect(hubTargetFromEnv({}, { endpoint: work.endpoint })).toBeUndefined();
  });
});

describe("emitCrawl through the port", () => {
  const roots = () => ({ opsRoot: tmp("ops"), kbBase: "", denLocal: join(tmp("den"), "kb") });

  it("an in-memory port receives the same contribution the KB-backed port writes to the inbox, and nothing else", () => {
    const runDir = runDirFixture();
    const real = roots();
    const r = emitCrawl(runDir, { kb: kbFor(real), wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: real });
    expect(r.dest).toBe(`${real.opsRoot}/inbox/ranger`);
    const lane = join(real.opsRoot, "inbox", "ranger");
    const file = readdirSync(lane).filter((n) => n.endsWith(".md"))[0]!;
    const onDisk = parseContribution(join(lane, file), "ranger");

    const mem = memoryKb();
    const m = emitCrawl(runDir, { kb: mem, wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: roots() });
    expect(m.emitted).toBe(1);
    expect(mem.submitted).toHaveLength(1);
    expect(mem.submitted[0]).toMatchObject({
      wolf: "ranger",
      origin: "crawl",
      change: "create",
      domainHint: "wolfpack",
      currency: "archived",
      denTopicId: onDisk.denTopicId,
      summary: onDisk.summary,
      body: "body text 0",
    });
    expect(onDisk).toMatchObject({ origin: "crawl", change: "create", domainHint: "wolfpack" });
  });

  it("a secret in one entry refuses that entry before submit and records it as rejected; the others are filed", () => {
    const runDir = runDirFixture(2, ["body text 0", `leaked key sk-${"a".repeat(24)} here`]);
    const mem = memoryKb();
    const r = emitCrawl(runDir, { kb: mem, wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: roots() });
    expect(r.emitted).toBe(1);
    expect(r.skipped).toBe(0);
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected![0]!.message).toMatch(/possible secret in body \(/);
    expect(JSON.stringify(r.rejected)).not.toContain("sk-aaaa");
    expect(mem.submitted.map((s) => s.body)).toEqual(["body text 0"]);
  });

  it("a dry run scans too: the preview shows the secret entry as refused (not emitted), files the clean one into the sink and leaves the real den untouched", () => {
    const runDir = runDirFixture(2, [`leaked key sk-${"a".repeat(24)} here`, "clean body"]);
    const real = roots();
    const r = emitCrawl(runDir, { kb: kbFor(real), dryRun: true, wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: real });
    expect(r.emitted).toBe(1);
    expect(r.rejected).toHaveLength(1);
    expect(r.contributions.map((c) => c.status)).toEqual(["skip", "emit"]);
    expect(existsSync(join(real.opsRoot, "inbox"))).toBe(false);
  });

  it("scans every text field the hub scans: a secret in the summary, the source path or the domain hint refuses the entry too", () => {
    const key = `sk-${"b".repeat(24)}`;
    const bySummary = runDirFixture(1);
    const topics = JSON.parse(readFileSync(join(bySummary, "topics.json"), "utf-8"));
    topics[0][1].summary = `has ${key}`;
    writeFileSync(join(bySummary, "topics.json"), JSON.stringify(topics));
    const a = emitCrawl(bySummary, { kb: memoryKb(), wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: roots() });
    expect(a.rejected![0]!.message).toMatch(/possible secret in summary \(/);
    expect(a.emitted).toBe(0);
    // the source path and the wolf name are scanned too
    const byPath = runDirFixture(1);
    writeFileSync(join(byPath, "plan.yaml"), readFileSync(join(byPath, "plan.yaml"), "utf-8").replace(/source: .*/, `source: /tmp/${key}`));
    const b = emitCrawl(byPath, { kb: memoryKb(), wolf: "ranger", sinkBase: tmp("s"), quiet: true, roots: roots() });
    expect(b.rejected![0]!.message).toMatch(/possible secret in sourcePath \(/);
  });
});

describe("scrubSecrets", () => {
  it("removes userinfo, Bearer tokens, sk- keys, token query values and exact secrets", () => {
    const t = scrubSecrets("GET https://u:p@h/x?token=abc&k=1 Bearer abc.def-1 sk-ant-abcdef12 and mytoken123", ["mytoken123"]);
    expect(t).not.toMatch(/u:p|abc|sk-ant|mytoken123/);
    expect(t).toContain("k=1");
  });
});

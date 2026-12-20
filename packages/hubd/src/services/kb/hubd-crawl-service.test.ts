/** A crawl released through the crawl service with a real hubd configured: the release is filed in the wolf's inbox lane through the port (the machine outbox delivers it, so the hub is not posted to here); the preview reads the hub's check and receipts routes; a retry is idempotent. */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKbPort } from "@wolfpack/kb-read/client";
import { createCrawlService, planCrawl, readPlan, readRunRecord, defaultEmit, runCrawl } from "@wolfpack/memory";
import { createHubServer, type HubServer } from "../../server.js";
import { wolfCast } from "../../testing/tokens.js";
import { contributionsDir } from "../../ports/layout.js";

const dataDir = mkdtempSync(join(tmpdir(), "hubd-crawlsvc-"));
const extra: string[] = [];
const tmp = (p: string) => (extra.push(mkdtempSync(join(tmpdir(), `hubd-crawlsvc-${p}-`))), extra[extra.length - 1]);
let hub: HubServer;
let token = "";
beforeAll(async () => {
  hub = await createHubServer({ dataDir });
  const cast = await wolfCast(hub, ["crawler"]);
  token = cast.wolves.crawler.Authorization.replace(/^Bearer /, "");
});
afterAll(async () => {
  await hub.close();
  for (const d of [dataDir, ...extra]) rmSync(d, { recursive: true, force: true });
});

describe("crawl service release with a real hubd configured", () => {
  it("previews against the hub's check route, files the release in the inbox lane without posting to the hub, and a second release re-sends nothing", async () => {
    const src = tmp("src");
    writeFileSync(join(src, "a.md"), "# A\nalpha\n");
    const crawlHome = tmp("home");
    const { sink } = planCrawl({ source: src, domain: "wolfpack", strategy: "by-folder", sinkBase: crawlHome });
    const plan = readPlan(join(sink.dir, "plan.yaml"));
    const runDir = sink.dir;
    writeFileSync(join(runDir, "topics.json"), JSON.stringify([[plan.batches[0].topic, { title: "T", summary: "s", body: "body text", events: [] }]]));
    writeFileSync(join(runDir, "history.json"), JSON.stringify({ title: "H", summary: "s", body: "history body", events: [] }));

    const ops = tmp("ops");
    const env = { WOLFPACK_HUB_URL: hub.url, WOLFPACK_HUB_TOKEN: token, KB_OPS: ops };
    const kb = createKbPort({ roots: { kbBase: "", opsRoot: ops, denLocal: "" }, hub: { baseUrl: hub.url, token } });
    const svc = createCrawlService({ crawlHome, env, kb, runner: { run: runCrawl as never, emit: defaultEmit() } });
    expect(svc.releaseTarget().kind).toBe("hub");
    const roots = { denLocal: join(tmp("den"), "kb") };

    const pv = await svc.previewRelease(runDir, { wolf: "crawler", roots });
    expect(pv.target.kind).toBe("hub");
    expect(pv.toEmit).toBeGreaterThan(0);
    // the hub answers the check route: nothing is held yet, so nothing is unchanged (an answer, not "unknown")
    expect(pv.hubUnchanged).toEqual(new Set());
    expect(pv.hubState).toBe("ok");

    const r = await svc.release(runDir, { wolf: "crawler", roots, confirmed: true });
    const filed = readdirSync(join(ops, "inbox", "crawler")).filter((f) => f.endsWith(".md"));
    expect(filed).toHaveLength(r.emitted);
    expect(readFileSync(join(ops, "inbox", "crawler", filed[0]), "utf-8")).toContain("from: crawler");
    expect(existsSync(contributionsDir(dataDir, "crawler"))).toBe(false); // no direct POST: delivery is the outbox's job
    expect(readRunRecord(runDir)).toBeUndefined(); // released without a run in this process: no record to amend
    expect(JSON.parse(readFileSync(join(runDir, "emitted.json"), "utf-8"))).toMatchObject({ emitted: r.emitted });

    const again = await svc.release(runDir, { wolf: "crawler", roots, confirmed: true });
    expect(again.emitted).toBe(0);
    expect(readdirSync(join(ops, "inbox", "crawler")).filter((f) => f.endsWith(".md"))).toHaveLength(filed.length);
  });
});

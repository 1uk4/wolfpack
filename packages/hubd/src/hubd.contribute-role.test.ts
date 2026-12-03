/** Contribute role (work-wolfpack-IpSnn6G): the route and the link frames refuse a wolf without the role on the workspace. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { emitCrawlToHub, planCrawl, readPlan } from "@wolfpack/memory";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentHash } from "@wolfpack/kb/shared";
import { contributionsDir } from "./layout.js";
import { createHubServer, type HubServer } from "./server.js";
import { wolfCast, registerWolfOnHost } from "./testing/tokens.js";
import { contributeRefusal, type RegistryWolf } from "./contribute-role.js";
import { createLinkContributions } from "./link-contributions.js";

const dataDir = mkdtempSync(join(tmpdir(), "hubd-role-"));
let hub: HubServer;
let operator: Record<string, string>;
let norole: Record<string, string>;
let nodomains: Record<string, string>;
beforeAll(async () => {
  hub = await createHubServer({ dataDir, curator: { enabled: false } });
  operator = (await wolfCast(hub, [], "elsewhere")).operator;
  norole = await registerWolfOnHost(hub, operator, "norole", "h-norole", { domains: ["elsewhere"] });
  nodomains = await registerWolfOnHost(hub, operator, "nodomains", "h-nodomains", { domains: [] });
});
afterAll(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const contribution = (from: string, body = "The body.") => ({
  from, denTopicId: "topic-r", change: "create", contentHash: contentHash(body), prevHash: null,
  domainHint: "wolfpack", summary: "Summary line.", submitted: "2026-10-01 12:00", body, origin: "crawl", sourcePath: "/src",
});

describe("contribute role", () => {
  it("refuses a wolf without the role on the workspace with a typed 403 and stores nothing", async () => {
    const res = await fetch(`${hub.url}/v1/contributions`, { method: "POST", headers: { "Content-Type": "application/json", ...norole }, body: JSON.stringify(contribution("norole")) });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("forbidden");
    expect(existsSync(contributionsDir(dataDir, "norole"))).toBe(false);
  });

  it("refuses a wolf with no domains granted at all (an empty list is no access, as for reads)", async () => {
    const res = await fetch(`${hub.url}/v1/contributions`, { method: "POST", headers: { "Content-Type": "application/json", ...nodomains }, body: JSON.stringify(contribution("nodomains")) });
    expect(res.status).toBe(403);
    expect(existsSync(contributionsDir(dataDir, "nodomains"))).toBe(false);
  });

  it("refuses a retired wolf and an unknown one, and lets a granted active wolf through", () => {
    const wolves: Record<string, RegistryWolf> = {
      old: { name: "old", status: "retired", roles: { wolfpack: "contributor" } },
      ok: { name: "ok", status: "active", roles: { wolfpack: "contributor" } },
      reader: { name: "reader", status: "active", roles: { wolfpack: "reader" } },
    };
    const look = (n: string) => wolves[n];
    expect(contributeRefusal(look, "old", "wolfpack")).toMatch(/retired/);
    expect(contributeRefusal(look, "ghost", "wolfpack")).toMatch(/not in the registry/);
    expect(contributeRefusal(look, "ok", "wolfpack")).toBeUndefined();
    expect(contributeRefusal(look, "reader", "wolfpack")).toMatch(/no contribute role/); // a reader may read but not contribute
  });

  it("lets an operator submit for any lane", async () => {
    const res = await fetch(`${hub.url}/v1/contributions`, { method: "POST", headers: { "Content-Type": "application/json", ...operator }, body: JSON.stringify(contribution("opfor")) });
    expect(res.status).toBe(201);
  });

  it("refuses a crawl release from a wolf without the role, with the hub's 403 status", async () => {
    const tmp = (p: string) => mkdtempSync(join(tmpdir(), `role-crawl-${p}-`));
    const dirs = [tmp("src"), tmp("sink"), tmp("run"), tmp("s1"), tmp("ops"), tmp("den")];
    try {
      writeFileSync(join(dirs[0], "a.md"), "# A\nalpha\n");
      const { sink } = planCrawl({ source: dirs[0], domain: "wolfpack", strategy: "by-folder", sinkBase: dirs[1] });
      const plan = readPlan(join(sink.dir, "plan.yaml"));
      writeFileSync(join(dirs[2], "plan.yaml"), readFileSync(join(sink.dir, "plan.yaml")));
      writeFileSync(join(dirs[2], "topics.json"), JSON.stringify([[plan.batches[0].topic, { title: "T", summary: "s", body: "body text", events: [] }]]));
      const token = norole.Authorization.replace(/^Bearer /, "");
      await expect(emitCrawlToHub(dirs[2], { baseUrl: hub.url, token }, { wolf: "norole", sinkBase: dirs[3], quiet: true, roots: { opsRoot: dirs[4], kbBase: "", denLocal: join(dirs[5], "kb") } })).rejects.toMatchObject({ status: 403 });
      expect(existsSync(contributionsDir(dataDir, "norole"))).toBe(false);
    } finally {
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  });

  it("answers a link frame from a wolf without the role with a rejected no_role ack", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-role-"));
    const lc = createLinkContributions({ dataDir: dir, inboxRoot: join(dir, "in"), receiptsRoot: join(dir, "rc"), hostOf: () => "box", send: () => false, receiptPollMs: 0, log: () => {}, roleRefusal: () => "no contribute role" });
    const ack = lc.onContribute("box", { t: "contribute", id: "x1", wolf: "alpha", contribution: contribution("alpha") });
    lc.stop();
    rmSync(dir, { recursive: true, force: true });
    expect(ack).toMatchObject({ status: "rejected", code: "no_role" });
  });
});

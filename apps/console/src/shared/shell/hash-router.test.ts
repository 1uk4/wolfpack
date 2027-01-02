/** Seam: src/shared/shell (hash-router.ts, old-paths.ts): hash addresses against manifests, and every old console path to its new address. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineSystem } from "../manifest.ts";
import { parseLayout } from "../panes/url.ts";
import { resolveHash } from "./hash-router.ts";
import { HASH_REDIRECTS, redirectHash, redirectLocation } from "./hash-redirects.ts";
import { oldLocationTarget } from "./old-paths.ts";

const systems = [
  defineSystem({ id: "work", label: "Work", required: true, routes: [{ id: "work", path: "/work", title: "Work" }], links: {}, nav: [] }),
  defineSystem({ id: "pack", label: "Pack", required: true, routes: [{ id: "pack", path: "/pack", title: "Pack" }], links: {}, nav: [] }),
];

describe("resolveHash", () => {
  it("finds a route by path, keeps the query, and shows not-found for anything else", () => {
    const hit = resolveHash("#/work?id=alpha", systems);
    assert.equal(hit.kind, "route");
    assert.equal(hit.kind === "route" && hit.route.id, "work");
    assert.equal(hit.query.get("id"), "alpha");
    assert.equal(resolveHash("#/work/", systems).kind, "route");
    assert.equal(resolveHash("", systems).kind, "home");
    assert.equal(resolveHash("#/pair?token=x", systems).kind, "pair");
    const miss = resolveHash("#/nope?x=1", systems);
    assert.equal(miss.kind === "not-found" && miss.path, "/nope");
  });
});

const OLD: [string, string, string][] = [
  // [pathname, search, new location]; one row per page under app/, plus the old redirects.
  ["/", "?x=1", "/#/?x=1"],
  ["/chat/new", "", "/#/threads"],
  ["/graph", "?activity=kb", "/#/graph?activity=kb"],
  ["/pipeline", "", "/#/graph"],
  ["/kb-activity", "", "/#/graph?activity=kb"],
  ["/kb-activity", "?domain=alpha", "/#/graph?activity=kb&domain=alpha"],
  ["/settings", "", "/#/pack?section=wolves"],
  ["/prompts", "", "/#/pack?section=wolves"],
  ["/pair", "", "/#/pair"],
  ["/pack", "", "/#/pack?section=machines"],
  ["/workspace", "", "/#/pack?section=domains"],
  ["/pack/keys", "", "/#/pack?section=keys"],
  ["/pack/nope", "", "/#/pack?section=machines"],
  ["/pack/updates", "", "/#/pack/updates"],
  ["/pack/wolves", "?wolf=my-hub-wolves%2Falpha&wolfTab=yaml", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&wolfTab=yaml"],
  ["/pack/wolves/my-hub-wolves/alpha", "", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha"],
  ["/pack/wolves/my-hub-wolves/alpha/access", "", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&wolfTab=access"],
  ["/pack/wolves/bad", "", "/#/pack?section=wolves"],
  ["/work", "?view=list", "/#/work?view=list"],
  ["/work/abc", "", "/#/work?id=abc"],
  ["/work/a%20b", "", "/#/work?id=a+b"],
  ["/kb/work/abc", "", "/#/work?id=abc"],
  ["/kb/entry/kb-alpha-1", "", "/#/kb/entry?id=kb-alpha-1"],
  ["/wolf/howler", "", "/#/threads?wolf=howler"],
  ["/wolf/howler/thread/home", "", "/#/threads?wolf=howler&id=home"],
  ["/wolf/howler/memory/topic/t1", "", "/#/memory/topic?wolf=howler&id=t1"],
  ["/nowhere/at/all", "?a=1", "/#/nowhere/at/all?a=1"],
];

describe("oldLocationTarget", () => {
  for (const [path, search, want] of OLD) {
    it(`${path}${search} goes to ${want}`, () => assert.equal(oldLocationTarget(path, search, ""), want));
  }

  it("mirrors proxy packRedirect: ?pack=<section> goes to the Pack and carries the origin page in from", () => {
    assert.equal(oldLocationTarget("/work", "?pack=keys&x=1", ""), "/#/pack?section=keys&from=%2Fwork%3Fx%3D1");
    assert.equal(oldLocationTarget("/", "?pack=nope", ""), "/#/pack?section=machines&from=%2F");
    assert.equal(
      oldLocationTarget("/work", "?pack=wolves&wolf=my-hub-wolves%2Falpha&view=prompt%3Asystem.ending-turn", ""),
      "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&wolfTab=prompts&view=prompt%3Asystem.ending-turn&from=%2Fwork",
    );
  });

  it("leaves the bare root, the API, framework paths and files alone, and does not bounce /pack through ?pack", () => {
    for (const p of ["/", "/api/x", "/_next/static/a.js", "/logo.png", "/index.html"]) assert.equal(oldLocationTarget(p, "", ""), null, p);
    assert.equal(oldLocationTarget("/api/x", "?pack=keys", ""), null);
    assert.equal(oldLocationTarget("/pack/keys", "?pack=devices", ""), "/#/pack?section=keys");
  });

  it("keeps an existing hash route when it moves a root query into it, so a pairing link can be /?code=c#/pair", () => {
    assert.equal(oldLocationTarget("/", "?code=c", "#/pair"), "/#/pair?code=c");
    assert.equal(oldLocationTarget("/", "?code=c", "#/pair?x=1"), "/#/pair?x=1&code=c");
    assert.equal(oldLocationTarget("/", "?code=c", ""), "/#/?code=c");
  });

  it("carries a pairing token from the old hash", () => {
    assert.equal(oldLocationTarget("/pair", "", "#token=abc"), "/#/pair?token=abc");
  });
});

// Nav regroup (work-wolfpack-hoOfU9f): every row ships inactive; a later task flips `active`. Tests force them on.
const ALL_ON = HASH_REDIRECTS.map((r) => ({ ...r, active: true }));
const OLD_TO_NEW: [string, string][] = [
  ["#/graph", "#/kb"],
  ["#/graph?focus=n1", "#/kb?focus=n1"],
  ["#/knowledge", "#/kb"],
  ["#/memory", "#/kb?tab=memory"],
  ["#/activity?target=x&kind=y", "#/kb?tab=activity&target=x&kind=y"],
  ["#/pack", "#/settings?tab=pack"],
  ["#/pack?section=keys&wolf=h%2Fa&tab=yaml", "#/settings?tab=pack&section=keys&wolf=h%2Fa&wolfTab=yaml"],
  ["#/pack?section=domains", "#/settings?tab=workspace"],
  ["#/pack/keys?wolf=h%2Fa", "#/settings?tab=pack&section=keys&wolf=h%2Fa"],
  ["#/pack/updates", "#/settings?tab=updates"],
  ["#/updates", "#/settings?tab=updates"],
  ["#/usage", "#/settings?tab=usage"],
  ["#/work?tab=approvals&workspace=alpha", "#/needs-you?workspace=alpha"],
  ["#/work?tab=approvals&item=work-a-1&workspace=alpha", "#/work?id=work-a-1&workspace=alpha"],
  ["#/work?tab=approvals&id=work-a-1", "#/work?id=work-a-1"],
];

describe("hash redirects (nav regroup)", () => {
  it("ships every row on", () => {
    for (const [from, to] of OLD_TO_NEW) assert.equal(redirectHash(from), to, from);
  });
  it("sends each old route to its new page and tab, carrying the query", () => {
    for (const [from, to] of OLD_TO_NEW) assert.equal(redirectHash(from, ALL_ON), to, from);
  });
  it("leaves a route that has its own page alone, and does not duplicate tab", () => {
    assert.equal(redirectHash("#/memory/topic?wolf=a&id=t1", ALL_ON), null);
    assert.equal(redirectHash("#/activity/x", ALL_ON), null);
    assert.equal(redirectHash("#/memory?tab=x", ALL_ON), "#/kb?tab=memory");
  });
  it("never loops: a target is not redirected again", () => {
    for (const [, to] of OLD_TO_NEW) assert.equal(redirectHash(to, ALL_ON), null, to);
  });
  it("resolveHash follows an active redirect", () => {
    const kb = defineSystem({ id: "knowledge", label: "K", required: false, routes: [{ id: "kb", path: "/kb", title: "KB" }], links: {}, nav: [] });
    const hit = resolveHash("#/graph?focus=n1", [kb], ALL_ON);
    assert.equal(hit.kind === "route" && hit.route.path, "/kb");
    assert.equal(hit.query.get("focus"), "n1");
    assert.equal(resolveHash("#/graph", [kb]).kind, "route"); // the Knowledge rows are on in the shipped table
    assert.equal(
      resolveHash(
        "#/usage",
        [kb],
        ALL_ON.map((r) => ({ ...r, active: false })),
      ).kind,
      "not-found",
    ); // an inactive row does not redirect
  });
  it("redirects the old routes inside a multi-pane hash", () => {
    const l = parseLayout("#/~p=%2Fwork~%2Fmemory&r=0.5&o=0", ALL_ON);
    assert.deepEqual(
      l?.panes.map((p) => p.route),
      ["/work", "/kb?tab=memory"],
    );
  });
});

describe("redirectLocation (the address bar on load)", () => {
  it("rewrites a moved hash in place, an old path to its hash address, and an old path whose target hash also moved", () => {
    assert.equal(redirectLocation("/", "", "#/graph?focus=n1"), "/#/kb?focus=n1");
    assert.equal(redirectLocation("/work/a", "", ""), "/#/work?id=a");
    assert.equal(redirectLocation("/memory", "", ""), "/#/kb?tab=memory");
    assert.equal(redirectLocation("/", "", "#/work"), null);
  });
});

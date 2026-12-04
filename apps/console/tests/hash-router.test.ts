/** Seam: src/shared/shell (hash-router.ts, old-paths.ts): hash addresses against manifests, and every old console path to its new address. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { defineSystem } from "../src/shared/manifest.ts";
import { resolveHash } from "../src/shared/shell/hash-router.ts";
import { OLD_PAGES, oldLocationTarget } from "../src/shared/shell/old-paths.ts";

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
	["/pack/wolves", "?wolf=my-hub-wolves%2Falpha&wolfTab=yaml", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&tab=yaml"],
	["/pack/wolves/my-hub-wolves/alpha", "", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha"],
	["/pack/wolves/my-hub-wolves/alpha/access", "", "/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&tab=access"],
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
			"/#/pack?section=wolves&wolf=my-hub-wolves%2Falpha&tab=prompts&view=prompt%3Asystem.ending-turn&from=%2Fwork",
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

describe("OLD_PAGES", () => {
	it("has a redirect row for every page under app/ (a new page needs one)", () => {
		const root = join(import.meta.dirname, "..", "app");
		const pages: string[] = [];
		const walk = (dir: string, rel: string) => {
			for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
				if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`);
				else if (e.name === "page.tsx") pages.push(rel || "/");
			}
		};
		walk("", "");
		assert.ok(pages.length >= 17, `found ${pages.length} pages`);
		const rows = new Set(OLD_PAGES.map((p) => p.pattern));
		assert.deepEqual(pages.filter((p) => !rows.has(p)), []);
	});
});

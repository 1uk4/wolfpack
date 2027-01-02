/** Scoped tokens (owner, device, wolf:<name>@<machine>, machine:<id>): issue, redeem, enforcement, revocation, published key, gate marker. */
import { createHash } from "node:crypto";
import WebSocket from "ws";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWork, stageWork } from "@wolfpack/kb-store/client";
import type { PackFile } from "@wolfpack/protocol";
import { createTokenStore } from "./auth.js";
import { hubRoots, tokensFile } from "../../ports/layout.js";
import { readPack, writePack } from "../../ports/pack-file.js";
import { createHubServer, type HubServer } from "../../server.js";
import { verifySignedToken } from "@wolfpack/client/node";
import { generateHubKeyPair, signToken } from "./signed-token.js";
import { readSigningKey } from "../../adapters/signing-key.js";
import { V1_ROUTES } from "@wolfpack/protocol";
import { HUB_ROUTE_NAMES } from "../../server/route-names.js";
import { HANDLER_CHECKED, ROUTE_SCOPES, WOLF_VERBS, requireRouteScope } from "./scope-policy.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";
import { OP, seedTokens, workerHeaders } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const wolf = (machine: string, status: "active" | "retired" = "active") => ({
  machine,
  status,
  budget: { mode: "none" as const },
  plugins: [] as string[],
  roles: { wolfpack: "contributor" as const },
});
const basePack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { "demo-mac": { roles: ["worker"], channel: "stable" }, "other-mac": { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  wolves: { alpha: wolf("demo-mac"), ranger: wolf("other-mac"), howler: wolf("demo-mac", "retired") },
});
const BROWSER = { Authorization: "Bearer test-browser-token" };

/** Every V1_ROUTES entry the hub names, keyed by handler name. */
const NAMED = V1_ROUTES.flatMap((route) => {
  const n = HUB_ROUTE_NAMES[`${route.method} ${route.path}`];
  return n ? [{ name: n.name, hub: n.hub, public: n.public, route }] : [];
});
const BY_NAME = Object.fromEntries(NAMED.map((n) => [n.name, n.route]));

const clock = { t: Date.now() };
async function start(existing?: string) {
  clock.t = Date.now();
  const dir = existing ?? mkdtempSync(join(tmpdir(), "hubd-scopes-"));
  if (!existing) {
    tmp.push(dir);
    seedFixture(dir);
    await writePack(dir, basePack(), { expectRevision: 0 });
    seedTokens(dir, ["demo-mac"]);
    const file = tokensFile(dir);
    const store = JSON.parse(readFileSync(file, "utf8")) as { tokens: unknown[] };
    store.tokens.push({
      id: "tok-test-browser",
      hash: createHash("sha256").update("test-browser-token").digest("hex"),
      label: "b",
      kind: "browser",
      owner: "owner",
      createdAt: new Date().toISOString(),
    });
    writeFileSync(file, JSON.stringify(store));
  }
  const hub = await createHubServer({ dataDir: dir, packId: "demo", now: () => clock.t });
  servers.push(hub);
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const issue = async (scope: string, headers: Record<string, string> = OP) => {
    const r = await call("POST", "/v1/tokens", headers, { scope, label: "t" });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const as = (t: { body: Record<string, any> }) => ({ Authorization: `Bearer ${t.body.signedToken}` });
  return { dir, hub, call, issue, as };
}

describe("scoped tokens", () => {
  it("issues a wolf-scoped token whose signature verifies against the published key", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    expect(t.status).toBe(200);
    const pack = (await readPack(s.dir))!;
    const v = verifySignedToken({ kid: pack.signing!.kid!, publicKey: pack.signing!.publicKey, iss: "demo" }, t.body.signedToken);
    expect(v.ok && v.claims.scope).toBe("wolf:alpha@demo-mac");
    expect(t.body.kid).toBe(pack.signing!.kid);
  });

  it("refuses a scope for a wolf on another machine, an unknown wolf, a retired wolf and an unknown machine", async () => {
    const s = await start();
    for (const scope of ["wolf:alpha@other-mac", "wolf:ghost@demo-mac", "wolf:howler@demo-mac", "machine:nowhere"])
      expect((await s.issue(scope)).status, scope).toBe(400);
  });

  it("a pairing code bound to a scope is checked again at redeem", async () => {
    const s = await start();
    const store = createTokenStore(s.dir);
    const ok = store.mintPairingCode({ kind: "worker", hostId: "demo-mac", scope: "wolf:alpha@demo-mac" });
    const r = await s.call("POST", "/v1/pair", {}, { code: ok.code, label: "w" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).signedToken).toMatch(/^wpt1\./);
    const bad = store.mintPairingCode({ kind: "worker", hostId: "other-mac", scope: "wolf:alpha@other-mac" });
    expect((await s.call("POST", "/v1/pair", {}, { code: bad.code, label: "w" })).status).toBe(401);
  });

  it("a machine pairing code (scope machine:<id>) is minted by the owner only, and redeems as a worker token bound to that machine (work-wolfpack-hsWKiSN)", async () => {
    const s = await start();
    expect((await s.call("POST", "/v1/tokens/pairing-codes", BROWSER, { scope: "machine:demo-mac" })).status).toBe(403);
    expect((await s.call("POST", "/v1/tokens/pairing-codes", workerHeaders("demo-mac"), { scope: "machine:demo-mac" })).status).toBe(403);
    expect((await s.call("POST", "/v1/tokens/pairing-codes", OP, { scope: "machine:nowhere" })).status).toBe(400);
    const minted = await s.call("POST", "/v1/tokens/pairing-codes", OP, { scope: "machine:demo-mac" });
    expect(minted.status).toBe(200);
    const { code } = (await minted.json()) as { code: string };
    const r = await s.call("POST", "/v1/pair", {}, { code, label: "box", kind: "worker" });
    expect(r.status).toBe(200);
    const paired = (await r.json()) as { hostId?: string; signedToken?: string };
    expect(paired.hostId).toBe("demo-mac");
    expect(paired.signedToken).toMatch(/^wpt1\./);
  });

  it("a scoped machine code redeems once (a replay is 401) and only as the worker kind and host it is bound to (401 otherwise)", async () => {
    const s = await start();
    const mint = async () => ((await (await s.call("POST", "/v1/tokens/pairing-codes", OP, { scope: "machine:demo-mac" })).json()) as { code: string }).code;
    const code = await mint();
    expect((await s.call("POST", "/v1/pair", {}, { code, label: "box", kind: "worker" })).status).toBe(200);
    expect((await s.call("POST", "/v1/pair", {}, { code, label: "box", kind: "worker" })).status).toBe(401);
    const other = await mint();
    expect((await s.call("POST", "/v1/pair", {}, { code: other, label: "box", kind: "browser" })).status).toBe(401);
    expect((await s.call("POST", "/v1/pair", {}, { code: other, label: "box", kind: "worker", hostId: "other-mac" })).status).toBe(401);
    expect((await s.call("POST", "/v1/pair", {}, { code: other, label: "box", kind: "worker", hostId: "demo-mac" })).status).toBe(200); // a mismatch did not consume it
  });

  it("GET /v1/install is public; the script it serves rejects missing arguments with a usage message", async () => {
    const s = await start();
    const r = await s.call("GET", "/v1/install", {});
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/x-shellscript");
    const dir = mkdtempSync(join(tmpdir(), "hubd-install-"));
    tmp.push(dir);
    const script = join(dir, "install.sh");
    writeFileSync(script, await r.text());
    const sh = (...a: string[]) => spawnSync("/bin/sh", [script, ...a], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir } });
    for (const a of [[], ["--hub"], ["--hub", "https://hub.test"], ["--code", "abc"]]) {
      const bad = sh(...a);
      expect(bad.status, a.join(" ")).toBe(2);
      expect(bad.stderr).toContain("usage:");
    }
  });

  it("POST /v1/tokens is owner-only", async () => {
    const s = await start();
    expect((await s.issue("device", BROWSER)).status).toBe(403);
    expect((await s.issue("device", workerHeaders("demo-mac"))).status).toBe(403);
  });

  it("a wolf token acts only as its own wolf; a machine token only for its machine's wolves; a legacy worker token as before", async () => {
    const s = await start();
    const roots = hubRoots(s.dir);
    const mk = () => {
      const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "alpha", successCriteria: "ok" } as never).id as string;
      stageWork(roots, id, "approved");
      return id;
    };
    const claim = (id: string, h: Record<string, string>, w?: string) => s.call("PUT", `/v1/work/${id}/hold`, h, w ? { wolf: w } : undefined);
    const wolfTok = await s.issue("wolf:alpha@demo-mac");
    expect((await claim(mk(), s.as(wolfTok), "ranger")).status).toBe(403);
    expect((await claim(mk(), s.as(wolfTok), "alpha")).status).toBe(200);
    const machTok = await s.issue("machine:demo-mac");
    expect((await claim(mk(), s.as(machTok), "ranger")).status).toBe(403);
    expect((await claim(mk(), s.as(machTok), "alpha")).status).toBe(200);
    expect((await claim(mk(), workerHeaders("demo-mac"), "alpha")).status).toBe(200);
  });

  it("a device token cannot write the pack but can read it; a wolf token can read, not write", async () => {
    const s = await start();
    const wolfTok = await s.issue("wolf:alpha@demo-mac");
    expect((await s.call("GET", "/v1/pack", BROWSER)).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", s.as(wolfTok))).status).toBe(200);
    expect((await s.call("PUT", "/v1/pack", BROWSER, { pack: {} })).status).toBe(403);
    expect((await s.call("PATCH", "/v1/pack", s.as(wolfTok), { patch: {} })).status).toBe(403);
  });

  it("retiring a wolf revokes its tokens; the next request is 401", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    expect((await s.call("GET", "/v1/pack", s.as(t))).status).toBe(200);
    const tag = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    expect((await s.call("POST", "/v1/wolves/alpha/retire", { ...OP, "If-Match": tag })).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", s.as(t))).status).toBe(401);
  });

  it("removing a machine from the pack revokes its machine and wolf tokens", async () => {
    const s = await start();
    const m = await s.issue("machine:other-mac");
    const w = await s.issue("wolf:ranger@other-mac");
    const keep = await s.issue("machine:demo-mac");
    const cur = (await readPack(s.dir))!;
    const { ranger: _r, ...wolves } = cur.wolves;
    const { "other-mac": _m, ...machines } = cur.machines;
    const tag = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    expect((await s.call("PUT", "/v1/pack", { ...OP, "If-Match": tag }, { pack: { ...cur, wolves, machines } })).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", s.as(m))).status).toBe(401);
    expect((await s.call("GET", "/v1/pack", s.as(w))).status).toBe(401);
    expect((await s.call("GET", "/v1/pack", s.as(keep))).status).toBe(200);
  });

  it("startup publishes the public key and kid into pack.yaml once", async () => {
    const s = await start();
    const first = (await readPack(s.dir))!;
    expect(first.signing?.alg).toBe("ed25519");
    expect(first.signing?.kid).toMatch(/^[0-9a-f]{16}$/);
    expect(first.revision).toBe(2);
    await s.hub.close();
    servers.pop();
    await start(s.dir);
    expect((await readPack(s.dir))!.revision).toBe(2);
  });

  it("a gate marker is issued by an owner only, for a device token, and is short-lived", async () => {
    const s = await start();
    const dev = await s.issue("device");
    const id = dev.body.tokenId as string;
    expect((await s.call("POST", `/v1/tokens/${id}/gate`, BROWSER)).status).toBe(403);
    const g = await s.call("POST", `/v1/tokens/${id}/gate`, OP);
    expect(g.status).toBe(200);
    const body = (await g.json()) as Record<string, any>;
    const pack = (await readPack(s.dir))!;
    const v = verifySignedToken({ kid: pack.signing!.kid!, publicKey: pack.signing!.publicKey, iss: "demo" }, body.signedToken);
    expect(v.ok && v.claims.gate).toBe(true);
    expect(v.ok && v.claims.exp - v.claims.iat).toBeLessThanOrEqual(300);
    expect((await s.call("GET", "/v1/pack", { Authorization: `Bearer ${body.signedToken}` })).status).toBe(200);
  });

  it("every non-public hub route is classified for scopes (default deny) and has an explicit wolf verb entry", () => {
    const hub = NAMED.filter((n) => n.hub && !n.public).map((n) => n.name);
    expect(hub.filter((name) => !(name in ROUTE_SCOPES) && !HANDLER_CHECKED.has(name))).toEqual([]);
    expect(hub.filter((name) => !(name in (WOLF_VERBS ?? {})))).toEqual([]);
    expect(Object.keys(WOLF_VERBS ?? {}).filter((name) => !hub.includes(name))).toEqual([]);
  });

  it("every relayed write has a scope entry, and none is open to a wolf or machine token", () => {
    const writes = NAMED.filter((n) => !n.hub && !n.public && n.route.method !== "GET").map((n) => n.name);
    expect(writes).toContain("patchMemorySettings");
    expect(writes.filter((name) => !(name in ROUTE_SCOPES))).toEqual([]);
    expect(writes.filter((name) => ROUTE_SCOPES[name]?.some((k) => k === "wolf" || k === "machine"))).toEqual([]);
  });

  it("every thread relay route has a scope entry: reads for owner, device and wolf; writes for owner and device only", () => {
    const thread = NAMED.filter((n) => n.route.path.startsWith("/v1/threads")).map((n) => [n.name, n.route] as const);
    expect(thread.length).toBeGreaterThan(20);
    expect(thread.filter(([name]) => !(name in ROUTE_SCOPES)).map(([name]) => name)).toEqual([]);
    for (const [name, r] of thread) {
      expect([name, ROUTE_SCOPES[name]]).toEqual([name, r.method === "GET" ? ["owner", "device", "wolf"] : ["owner", "device"]]);
    }
  });

  it("a wolf token reads usage, usage stats, KB history, KB activity and activity stats; a machine token still cannot", async () => {
    const s = await start();
    const w = s.as(await s.issue("wolf:alpha@demo-mac"));
    for (const path of ["/v1/usage", "/v1/usage/stats?by=wolf", "/v1/kb/activity", "/v1/activity/stats"]) {
      expect([path, (await s.call("GET", path, w)).status]).toEqual([path, 200]);
    }
    // history of an unknown entry: the wolf token reaches the handler (a 4xx of its own), not the scope refusal
    expect((await s.call("GET", "/v1/kb/entries/kb-wolfpack-abcDEFG/history", w)).status).not.toBe(403);
    // the only guard against a machine token on these pack-wide reads is the route scope at dispatch: each of the five is refused
    const mach = s.as(await s.issue("machine:demo-mac"));
    for (const path of ["/v1/usage", "/v1/usage/stats?by=wolf", "/v1/kb/entries/kb-wolfpack-abcDEFG/history", "/v1/kb/activity", "/v1/activity/stats"]) {
      expect([path, (await s.call("GET", path, mach)).status]).toEqual([path, 403]);
    }
    expect((await s.call("GET", "/v1/tokens", w)).status).toBe(403);
  });

  it("a wolf token is refused owner-only verbs with a 403 naming the action", async () => {
    const s = await start();
    const w = s.as(await s.issue("wolf:alpha@demo-mac"));
    for (const [method, path, body] of [
      ["POST", "/v1/work/requests/r1/approve", undefined],
      ["POST", "/v1/work/requests/r1/reject", undefined],
      ["PATCH", "/v1/wolves/ranger", { patch: {} }],
    ] as const) {
      const r = await s.call(method, path, w, body);
      expect(r.status).toBe(403);
      const e = (await r.json()) as { error?: { code?: string; message?: string } };
      expect(e.error?.code).toBe("forbidden");
      expect(e.error?.message).toMatch(/owner-only/);
    }
  });

  it("a gate-marked token cannot mint, issue, gate or revoke, but reads", async () => {
    const s = await start();
    const dev = await s.issue("device");
    const id = dev.body.tokenId as string;
    const g = (await (await s.call("POST", "/v1/tokens/" + id + "/gate", OP)).json()) as Record<string, any>;
    const gate = { Authorization: "Bearer " + g.signedToken };
    expect((await s.call("POST", "/v1/tokens/pairing-codes", gate, {})).status).toBe(403);
    expect((await s.issue("device", gate)).status).toBe(403);
    expect((await s.call("POST", "/v1/tokens/" + id + "/gate", gate)).status).toBe(403);
    expect((await s.call("DELETE", "/v1/tokens/" + id, gate)).status).toBe(403);
    expect((await s.call("GET", "/v1/pack", gate)).status).toBe(200);
  });

  it("GET /v1/tokens lists scoped wolf and machine tokens with their scope, and the owner can revoke them", async () => {
    const s = await start();
    const w = await s.issue("wolf:alpha@demo-mac");
    const list = (await (await s.call("GET", "/v1/tokens", OP)).json()) as { items: { id: string; scope: string }[] };
    expect(list.items.find((d) => d.id === w.body.tokenId)?.scope).toBe("wolf:alpha@demo-mac");
    expect((await s.call("DELETE", "/v1/tokens/" + w.body.tokenId, OP)).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", s.as(w))).status).toBe(401);
  });

  it("the signing block is pinned: a PUT dropping it keeps it, a bogus key is 400", async () => {
    const s = await start();
    const before = (await readPack(s.dir))!;
    const tag = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    const { signing: _s, ...rest } = before;
    expect((await s.call("PUT", "/v1/pack", { ...OP, "If-Match": tag }, { pack: rest })).status).toBe(200);
    const after = (await readPack(s.dir))!;
    expect(after.signing).toEqual(before.signing);
    const tag2 = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    const bogus = await s.call(
      "PUT",
      "/v1/pack",
      { ...OP, "If-Match": tag2 },
      { pack: { ...rest, revision: after.revision, signing: { alg: "ed25519", publicKey: "nope", kid: "x" } } },
    );
    expect(bogus.status).toBe(400);
    expect((await readPack(s.dir))!.signing).toEqual(before.signing);
  });

  it("retiring a wolf closes its open event stream at once", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    const ev = await fetch(s.hub.url + "/v1/events", { headers: s.as(t) });
    expect(ev.status).toBe(200);
    const reader = ev.body!.getReader();
    await reader.read();
    const tag = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    expect((await s.call("POST", "/v1/wolves/alpha/retire", { ...OP, "If-Match": tag })).status).toBe(200);
    const ended = await Promise.race([
      (async () => {
        try {
          for (;;) if ((await reader.read()).done) return true;
        } catch {
          return true;
        }
      })(),
      new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
    ]);
    expect(ended).toBe(true);
  });

  it("a wolf token cannot open the machine link or post activity as the machine", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(s.hub.url.replace("http", "ws") + "/v1/link", { headers: s.as(t) });
      ws.on("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(101));
      ws.on("error", () => {});
    });
    expect(status).toBe(403);
    expect((await s.call("POST", "/v1/activity", s.as(t), { events: [] })).status).toBe(403);
  });

  it("a wolf token stops working when its wolf moves to another machine", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    const tag = (await s.call("GET", "/v1/pack", OP)).headers.get("etag")!;
    expect((await s.call("PATCH", "/v1/wolves/alpha", { ...OP, "If-Match": tag }, { machine: "other-mac" })).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", s.as(t))).status).toBe(401);
  });

  it("rejects a scoped signed token that is expired, from another key, or from another pack", async () => {
    const s = await start();
    const t = await s.issue("wolf:alpha@demo-mac");
    const key = readSigningKey(s.dir)!;
    const claims = { sub: t.body.tokenId as string, scope: "wolf:alpha@demo-mac", jti: "j" };
    const bearer = (tok: string) => ({ Authorization: "Bearer " + tok });
    const good = signToken(key, { ...claims, iss: "demo", now: clock.t }).token;
    expect((await s.call("GET", "/v1/pack", bearer(good))).status).toBe(200);
    expect((await s.call("GET", "/v1/pack", bearer(signToken(generateHubKeyPair(), { ...claims, iss: "demo", now: clock.t }).token))).status).toBe(401);
    expect((await s.call("GET", "/v1/pack", bearer(signToken(key, { ...claims, iss: "elsewhere", now: clock.t }).token))).status).toBe(401);
    clock.t += 73 * 3_600_000;
    expect((await s.call("GET", "/v1/pack", s.as(t))).status).toBe(401);
  });

  // Console/browser-only routes. CLASSIFIED ones are refused by the dispatch scope check itself; HANDLER_REFUSED ones keep their own error codes and
  // messages (request_forbidden, the owner-device wording, per-domain grants for the KB sync), so only the 403 is pinned for them.
  const CLASSIFIED = [
    "hubKbRemoveSection",
    "hubKbRebuildPreview",
    "hubKbRebuildApply",
    "hubKbRebuildRestore",
    "hubKbRebuildList",
    "hubMachineKeys",
    "hubSettings",
    "hubGetPref",
    "hubPutPref",
    "hubGetGraphPositions",
    "hubPutGraphPositions",
    "hubSttToken",
    "hubListDevices",
    "hubRevokeDevice",
    "hubMintPairingCode",
    "hubActivityPresence",
    // the pack routes that replaced /v1/registry/* (hosts, wolves, subscriptions as wolf roles, domains as workspaces)
    "hubCreateMachine",
    "hubDeleteMachine",
    "hubCreateWolf",
    "hubPatchWolf",
    "hubDeleteWolf",
    "hubRetireWolf",
    "hubCreateWorkspace",
    "hubPatchWorkspace",
    "hubDeleteWorkspace",
  ];
  const HANDLER_REFUSED = [
    "hubKbCommit",
    "hubMachineCommand",
    "hubMachineKeyAck",
    "hubListApprovals",
    "hubApproveApproval",
    "hubRejectApproval",
    "hubGraduateDirect",
  ];

  it("a wolf token and a machine token cannot answer a hand-off card through the hub relay", async () => {
    const s = await start();
    for (const scope of ["wolf:alpha@demo-mac", "machine:demo-mac"]) {
      const headers = s.as(await s.issue(scope));
      for (const verb of ["answer", "skip", "submit"]) {
        const r = await s.call("POST", `/v1/threads/alpha%2Fhome/cards/handoff-work-wolfpack-abc1234-1/${verb}`, headers, {});
        expect(r.status, `${scope} ${verb}`).toBe(403);
      }
    }
  });

  it("a wolf token and a machine token are refused on every console-only route (the scope check itself for the classified ones)", async () => {
    const s = await start();
    const wolfT = await s.issue("wolf:alpha@demo-mac");
    const machT = await s.issue("machine:demo-mac");
    for (const name of [...CLASSIFIED, ...HANDLER_REFUSED]) {
      const r = BY_NAME[name]!;
      const path = r.path.replace(/:\w+/g, "x");
      for (const [who, t] of [
        ["wolf", wolfT],
        ["machine", machT],
      ] as const) {
        const res = await s.call(r.method, path, s.as(t), r.method === "GET" || r.method === "DELETE" ? undefined : {});
        expect(res.status, `${name} as ${who}`).toBe(403);
        if (CLASSIFIED.includes(name))
          expect(((await res.json()) as { error?: { message?: string } }).error?.message, `${name} as ${who}`).toMatch(/-scoped token cannot do this/);
      }
    }
  });

  it("the model catalog is readable by a wolf token (explicit READERS entry), while the public machine keys stay console-only", async () => {
    const s = await start();
    const wolfT = await s.issue("wolf:alpha@demo-mac");
    expect((await s.call("GET", "/v1/models", s.as(wolfT))).status).toBe(200);
    expect((await s.call("GET", "/v1/machines/keys", s.as(wolfT))).status).toBe(403);
    expect(ROUTE_SCOPES.hubMachineKeys).toEqual(["owner", "device"]);
    // file text and diffs can carry secrets: console/browser only; the metadata routes stay readable by a wolf
    expect([ROUTE_SCOPES.getWorkspaceFile, ROUTE_SCOPES.getWorkspaceDiff, ROUTE_SCOPES.getWorkspaceListing]).toEqual([
      ["owner", "device"],
      ["owner", "device"],
      ["owner", "device"],
    ]);
    // cleanup and rebuild run commands and delete worktrees: owner devices only, a wolf token never
    for (const n of [
      "workspaceCleanupPlan",
      "workspaceCleanupApply",
      "workspaceRebuildPlan",
      "workspaceRebuildStart",
      "getWorkspaceRebuild",
      "abortWorkspaceRebuild",
    ]) {
      expect(ROUTE_SCOPES[n], n).toEqual(["owner", "device"]);
    }
    expect([ROUTE_SCOPES.getWorkspaceTree, ROUTE_SCOPES.getWorkspaceBaseDiff, ROUTE_SCOPES.streamWorkspaceEvents]).toEqual([
      ["owner", "device", "wolf"],
      ["owner", "device", "wolf"],
      ["owner", "device", "wolf"],
    ]);
  });

  it("setting keep-local on a session topic is for owner and device tokens; a wolf token is refused", () => {
    expect(() => requireRouteScope({ scope: { kind: "owner" } }, "putMemoryKeepLocal")).not.toThrow();
    expect(() => requireRouteScope({ scope: { kind: "device" } } as never, "putMemoryKeepLocal")).not.toThrow();
    expect(() => requireRouteScope({ scope: { kind: "wolf" } } as never, "putMemoryKeepLocal")).toThrow(/cannot do this/);
  });

  it("model reachability (?wolf=, ?machine=) reveals key presence: owner and device, or a wolf or machine asking about itself; the plain list stays open to readers", async () => {
    const s = await start();
    const wolfT = await s.issue("wolf:alpha@demo-mac");
    const machT = await s.issue("machine:demo-mac");
    const status = async (q: string, h: Record<string, string>) => (await s.call("GET", "/v1/models" + q, h)).status;
    expect(await status("?wolf=alpha", s.as(wolfT))).toBe(200);
    expect(await status("?wolf=ranger", s.as(wolfT))).toBe(403);
    expect(await status("?machine=other-box", s.as(wolfT))).toBe(403);
    expect(await status("?machine=demo-mac", s.as(machT))).toBe(200);
    expect(await status("?machine=other-box", s.as(machT))).toBe(403);
    expect(await status("?wolf=alpha", s.as(machT))).toBe(200);
    expect(await status("?wolf=ranger", s.as(machT))).toBe(403);
    expect(await status("?wolf=alpha", BROWSER)).toBe(200); // device: the console, owner-equivalent
    expect(await status("?wolf=alpha", OP)).toBe(200);
    expect(await status("", BROWSER)).toBe(200);
  });

  it("requireRouteScope throws on a route name that is not a protocol route", () => {
    expect(() => requireRouteScope({ scope: { kind: "owner" } }, "noSuchRoute")).toThrow(/not a protocol route/);
  });
});

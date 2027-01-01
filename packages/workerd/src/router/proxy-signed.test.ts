/** Offline signed-token auth and the read-only KB routes on /direct/v1 (work-wolfpack-FAfg6yM). No hub exists in these tests: the cached key is all the server has. */
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifySignedToken } from "@wolfpack/client/node";
import { DIRECT_TOKEN_HEADER, ensureDirectToken } from "./direct-token.js";
import { WorkerdServer } from "./proxy.js";
import { staticRegistry } from "../adapters/registry.js";
import { V1_ROUTES } from "@wolfpack/protocol";
import { DEVICE_WRITE_ROUTES, SigningKeyHolder } from "./signed-auth.js";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const kid = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex")
    .slice(0, 16);
  return { privateKey, kid, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string };
}
type Hub = ReturnType<typeof keypair>;
/** Sign by hand, from the documented format `wpt1.<b64 claims>.<b64 sig over "wpt1.<payload>">`, not with the hub's code. */
function mint(hub: Hub, o: { scope?: string; iat?: number; exp?: number; kid?: string; iss?: string } = {}): string {
  const iat = o.iat ?? NOW / 1000 - 60;
  const claims = { iss: o.iss ?? "demo-pack", jti: "j1", sub: "tok1", scope: o.scope ?? "device", kid: o.kid ?? hub.kid, iat, exp: o.exp ?? iat + 72 * 3600 };
  const head = `wpt1.${b64(JSON.stringify(claims))}`;
  return `${head}.${b64(sign(null, Buffer.from(head), hub.privateKey as KeyObject))}`;
}
const packBody = (hub: Hub, iss = "demo-pack") =>
  JSON.stringify({ pack: { pack: { id: iss }, signing: { alg: "ed25519", publicKey: hub.publicKeyPem, kid: hub.kid } } });
const okFetch = (body: string) => (async () => new Response(body)) as typeof fetch;

describe("direct path with signed tokens and the KB mirror", () => {
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  async function rig(o: { now?: number } = {}) {
    const hub = keypair();
    const cfg = mkdtempSync(join(tmpdir(), "workerd-signed-"));
    const mirror = join(cfg, "kb-mirror");
    for (const d of ["acme", "secret", "demo"]) mkdirSync(join(mirror, d, "entries"), { recursive: true });
    writeFileSync(join(mirror, "acme", "entries", "kb-acme-a1.md"), "---\nid: kb-acme-a1\ntitle: Ranger notes\n---\nSee [[kb-acme-a2]].\n");
    writeFileSync(join(mirror, "acme", "entries", "kb-twin.md"), "---\ntitle: Twin A\n---\na\n");
    writeFileSync(join(mirror, "demo", "entries", "kb-twin.md"), "---\ntitle: Twin B\n---\nb\n");
    mkdirSync(join(mirror, "acme", "entries", "kb-dir.md"));
    writeFileSync(join(mirror, "secret", "entries", "kb-secret-s1.md"), "---\nid: kb-secret-s1\ntitle: Hidden\n---\nbody\n");
    // Online once: the pack publishes the public key; the cache is written. Then the "hub" is gone.
    const holder = new SigningKeyHolder(cfg);
    const cached = await holder.refresh({ hubUrl: "https://hub.example.test", token: "t", fetch: okFetch(packBody(hub)) });
    const seen: IncomingHttpHeaders[] = [];
    const wolf = createServer((req, res) => {
      seen.push(req.headers);
      res.end("{}");
    });
    await new Promise<void>((r) => wolf.listen(0, "127.0.0.1", r));
    const up = `http://127.0.0.1:${(wolf.address() as AddressInfo).port}`;
    const srv = new WorkerdServer({
      registry: staticRegistry({ alpha: up, beta: up }),
      directToken: () => ensureDirectToken(cfg),
      signedAuth: { key: () => holder.get(), machine: "howler", now: () => o.now ?? NOW },
      kbRead: { mirrorDir: mirror, localDomains: () => ["acme", "demo"] },
    });
    const url = await srv.listen();
    closers.push(
      () => srv.close(),
      () => new Promise<void>((r) => wolf.close(() => r())),
      () => rmSync(cfg, { recursive: true, force: true }),
    );
    return { url, hub, cfg, cached, seen, localToken: ensureDirectToken(cfg) };
  }
  const get = (url: string, token: string, method = "GET") => fetch(url, { method, headers: { authorization: `Bearer ${token}` } });

  it.each([
    ["PUT", "skills/notes"],
    ["DELETE", "skills/notes"],
    ["PUT", "prompts/notes"],
    ["DELETE", "prompts/notes"],
    ["PUT", "settings"],
    ["POST", "settings/reveal"],
    ["POST", "settings/restart"],
  ])("lets only the owner %s %s: signed wolf, machine and device tokens are refused", async (method, sub) => {
    const r = await rig();
    // The second spelling still matches the route: an encoded wolf name, doubled and trailing slashes.
    for (const path of [`wolves/alpha/${sub}`, `wolves//%61lpha/${sub}/`]) {
      const send = async (headers: Record<string, string>) => (await fetch(`${r.url}/direct/v1/${path}`, { method, headers })).status;
      for (const scope of ["wolf:alpha@howler", "machine:howler", "device"])
        expect(await send({ authorization: `Bearer ${mint(r.hub, { scope })}` }), `${scope} ${path}`).toBe(403);
      expect(r.seen.length, "nothing refused reaches the wolf").toBe(path.includes("//") ? 2 : 0);
      expect(await send({ authorization: `Bearer ${mint(r.hub, { scope: "owner" })}` }), path).toBe(200);
      expect(await send({ [DIRECT_TOKEN_HEADER]: r.localToken }), path).toBe(200);
    }
  });

  it("lets a wolf token read its own skills", async () => {
    const r = await rig();
    expect((await get(`${r.url}/direct/v1/wolves/alpha/skills/notes`, mint(r.hub, { scope: "wolf:alpha@howler" }))).status).toBe(200);
  });

  it.each(["machine:howler", "wolf:alpha@howler"])("lets a %s token neither answer nor skip a hand-off card", async (scope) => {
    const r = await rig();
    const post = async (card: string, verb: string, headers: Record<string, string>) =>
      (await fetch(`${r.url}/direct/v1/threads/alpha%2Fhome/cards/${card}/${verb}`, { method: "POST", headers, body: "{}" })).status;
    const bearer = (s: string) => ({ authorization: `Bearer ${mint(r.hub, { scope: s })}` });
    for (const verb of ["answer", "skip", "submit"])
      for (const card of ["handoff-work-wolfpack-abc1234-1", "%68andoff-work-wolfpack-abc1234-1"])
        expect(await post(card, verb, bearer(scope)), `${verb} ${card}`).toBe(403);
    expect(r.seen).toEqual([]); // nothing reached the wolf
    expect(await post("call-1", "answer", bearer(scope))).toBe(200); // other cards are as before
    for (const headers of [bearer("owner"), bearer("device"), { [DIRECT_TOKEN_HEADER]: r.localToken }])
      expect(await post("handoff-work-wolfpack-abc1234-1", "answer", headers)).toBe(200);
  });

  it.each(["machine:howler", "wolf:alpha@howler"])("lets a %s token neither deliver a wolf message nor decide one nor send", async (scope) => {
    const r = await rig();
    const post = async (verb: string, headers: Record<string, string>) =>
      (await fetch(`${r.url}/direct/v1/wolves/alpha/messages/${verb}`, { method: "POST", headers, body: "{}" })).status;
    for (const verb of ["inbound", "decided"]) expect(await post(verb, { authorization: `Bearer ${mint(r.hub, { scope })}` }), verb).toBe(403);
    const send = await fetch(`${r.url}/direct/v1/wolves/alpha/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${mint(r.hub, { scope })}` },
      body: "{}",
    });
    expect(send.status).toBe(403);
    expect(r.seen).toEqual([]); // nothing reached the wolf
  });

  it("accepts a valid signed token with no hub; refuses it once expired, accepting it 1 s before exp", async () => {
    const early = await rig({ now: NOW - 1000 });
    expect(early.cached).toBe(true);
    expect(statSync(join(early.cfg, "signing-key.json")).mode & 0o777).toBe(0o600);
    const iat = NOW / 1000 - 72 * 3600;
    const token = (r: Awaited<ReturnType<typeof rig>>) => mint(r.hub, { iat, exp: iat + 72 * 3600 });
    expect((await get(`${early.url}/direct/v1/wolves`, token(early))).status).toBe(200);
    const late = await rig({ now: NOW + 1000 });
    const res = await get(`${late.url}/direct/v1/wolves`, token(late));
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain("expired"); // a flat message; the reason goes to the log
  });

  it("refuses another key, a forged scope, an unknown kid, a lifetime over 72 h, a future iat and non-canonical base64", async () => {
    const r = await rig();
    const bad = async (t: string) => (await get(`${r.url}/direct/v1/wolves`, t)).status;
    expect(await bad(mint(keypair()))).toBe(401);
    const [h, p, s] = mint(r.hub).split(".");
    const forged = { ...JSON.parse(Buffer.from(p!, "base64url").toString()), scope: "owner" };
    expect(await bad(`${h}.${b64(JSON.stringify(forged))}.${s}`)).toBe(401);
    expect(await bad(mint(r.hub, { kid: "k2" }))).toBe(401);
    expect(await bad(mint(r.hub, { exp: NOW / 1000 - 60 + 72 * 3600 + 1 }))).toBe(401);
    expect(await bad(mint(r.hub, { iat: NOW / 1000 + 600, exp: NOW / 1000 + 1200 }))).toBe(401);
    expect(await bad(`${h}.${p}.${s}=`)).toBe(401);
  });

  it("agrees with the shared protocol vector (same literal token, key and verdicts)", () => {
    const key = {
      iss: "demo-pack",
      kid: "326374fb2a364555",
      publicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAaGMBthJX6I9OCJcNIZnLF14EdMOiUdYW8HEoKRI+NOo=\n-----END PUBLIC KEY-----\n",
    };
    const token =
      "wpt1.eyJpc3MiOiJkZW1vLXBhY2siLCJqdGkiOiJqMSIsInN1YiI6InRvazEiLCJzY29wZSI6ImRldmljZSIsImtpZCI6IjMyNjM3NGZiMmEzNjQ1NTUiLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMzYwMH0.mbkl8JOBqzbvadZq6WG-EH1Xl5sS7JFK39-2HnRAMwL0j_XQpWuU0XZ4uOKaZIAaAPgInC6169LqlRZHIL-3DA";
    expect(verifySignedToken(key, token, 1700000010_000).ok).toBe(true);
    expect(verifySignedToken(key, token, 1700003600_000)).toEqual({ ok: false, reason: "expired" });
  });

  it("scopes machine and wolf tokens: other machine 403 everywhere; a wolf token sees only its own wolf and no KB", async () => {
    const r = await rig();
    const other = mint(r.hub, { scope: "machine:ranger" });
    for (const p of ["/wolves", "/threads?wolf=alpha", "/kb/domains"]) expect((await get(`${r.url}/direct/v1${p}`, other)).status).toBe(403);
    expect((await get(`${r.url}/direct/v1/wolves`, mint(r.hub, { scope: "machine:howler" }))).status).toBe(200);
    const w = mint(r.hub, { scope: "wolf:alpha@howler" });
    const list = (await (await get(`${r.url}/direct/v1/wolves`, w)).json()) as { wolves: { name: string }[] };
    expect(list.wolves.map((x) => x.name)).toEqual(["alpha"]);
    expect((await get(`${r.url}/direct/v1/threads?wolf=alpha`, w)).status).toBe(200);
    expect((await get(`${r.url}/direct/v1/threads?wolf=beta`, w)).status).toBe(403);
    expect((await get(`${r.url}/direct/v1/kb/domains`, w)).status).toBe(403);
    expect((await get(`${r.url}/direct/v1/threads?wolf=alpha`, mint(r.hub, { scope: "wolf:alpha@ranger" }))).status).toBe(403);
  });

  it("lists every device-writable route as a non-GET V1_ROUTES key", () => {
    const writes = new Set(V1_ROUTES.filter((x) => x.method !== "GET").map((x) => `${x.method} ${x.path}`));
    expect([...DEVICE_WRITE_ROUTES].filter((k) => !writes.has(k))).toEqual([]);
  });

  it("lets a device token write only the allowlisted thread routes: every other non-GET route is 403, owner is not restricted", async () => {
    const r = await rig();
    const device = mint(r.hub, { scope: "device" });
    const owner = mint(r.hub, { scope: "owner" });
    const send = (t: string, method: string, path: string) =>
      fetch(`${r.url}/direct${path}`, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: "{}" });
    const params: Record<string, string> = { name: "alpha", id: "alpha/t1", callId: "c1", page: "1", qid: "q1", rid: "r1", domain: "acme", key: "k" };
    const pathOf = (p: string) => p.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(params[k] ?? `p-${k}`));
    const slipped: string[] = [];
    for (const x of V1_ROUTES)
      if (x.method !== "GET" && !DEVICE_WRITE_ROUTES.has(`${x.method} ${x.path}`) && (await send(device, x.method, pathOf(x.path))).status !== 403)
        slipped.push(`${x.method} ${x.path}`);
    expect(slipped).toEqual([]);
    expect((await send(device, "POST", pathOf("/v1/threads/:id/abort"))).status).not.toBe(403);
    expect((await send(owner, "PUT", pathOf("/v1/wolves/:name/settings"))).status).toBe(200);
    expect((await send(owner, "PATCH", pathOf("/v1/wolves/:name/memory/settings"))).status).toBe(200);
  });

  it("never forwards a hub bearer to the wolf, with the local token alone or beside a bearer", async () => {
    const r = await rig();
    const signed = mint(r.hub);
    expect((await fetch(`${r.url}/direct/v1/threads?wolf=alpha`, { headers: { [DIRECT_TOKEN_HEADER]: r.localToken } })).status).toBe(200);
    expect(
      (await fetch(`${r.url}/direct/v1/threads?wolf=alpha`, { headers: { [DIRECT_TOKEN_HEADER]: r.localToken, authorization: `Bearer ${signed}` } })).status,
    ).toBe(200);
    expect((await get(`${r.url}/direct/v1/threads?wolf=alpha`, signed)).status).toBe(200);
    expect(r.seen).toHaveLength(3);
    for (const h of r.seen) expect(h.authorization).toBeUndefined();
  });

  it("serves a local workspace's KB entry read-only; refuses writes, other workspaces, traversal ids, directories and ambiguous ids", async () => {
    const r = await rig();
    const t = mint(r.hub);
    const entry = await get(`${r.url}/direct/v1/kb/entries/kb-acme-a1?domain=acme`, t);
    expect(entry.status).toBe(200);
    expect(await entry.json()).toMatchObject({
      id: "kb-acme-a1",
      title: "Ranger notes",
      domain: "acme",
      body: "See [[kb-acme-a2]].\n",
      wikilinks: [{ target: "kb-acme-a2", exists: false }],
    });
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-acme-a1`, t, "POST")).status).toBe(403);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-acme-a1`, t, "DELETE")).status).toBe(403);
    const opt = await get(`${r.url}/direct/v1/kb/entries/kb-acme-a1`, t, "OPTIONS");
    expect([opt.status, opt.headers.get("allow")]).toEqual([405, "GET"]);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-acme-a1`, t, "HEAD")).status).toBe(200);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-secret-s1?domain=secret`, t)).status).toBe(404);
    for (const id of ["..%2f..%2fsecret%2fentries%2fkb-secret-s1", "a%2fb"]) expect((await get(`${r.url}/direct/v1/kb/entries/${id}`, t)).status).toBe(400);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-dir?domain=acme`, t)).status).toBe(404);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-twin`, t)).status).toBe(409);
    expect((await get(`${r.url}/direct/v1/kb/entries/kb-twin?domain=demo`, t)).status).toBe(200);
    expect(await (await get(`${r.url}/direct/v1/kb/domains`, t)).json()).toEqual({ items: [{ name: "acme" }, { name: "demo" }] });
  });

  describe("refreshing the cached key", () => {
    const fresh = async () => {
      const r = await rig();
      return { ...r, holder: new SigningKeyHolder(r.cfg) };
    };
    const refresh = (h: SigningKeyHolder, f: typeof fetch, hubUrl = "https://hub.example.test") => h.refresh({ hubUrl, token: "t", fetch: f });

    it("keeps the cached key when the hub is down, has no signing key, serves a bad PEM or a mismatched kid, or the URL is plain http off loopback", async () => {
      const { holder, hub } = await fresh();
      expect(holder.get()?.kid).toBe(hub.kid);
      const down = (async () => Promise.reject(new Error("ECONNREFUSED"))) as typeof fetch;
      expect(await refresh(holder, down)).toBe(true);
      expect(await refresh(holder, okFetch(JSON.stringify({ pack: { pack: { id: "demo-pack" } } })))).toBe(true);
      const other = keypair();
      const bad = JSON.stringify({ pack: { pack: { id: "demo-pack" }, signing: { alg: "ed25519", publicKey: "not a pem", kid: "x" } } });
      await refresh(holder, okFetch(bad));
      const wrongKid = JSON.stringify({
        pack: { pack: { id: "demo-pack" }, signing: { alg: "ed25519", publicKey: other.publicKeyPem, kid: "0000000000000000" } },
      });
      await refresh(holder, okFetch(wrongKid));
      let called = false;
      await refresh(holder, (async () => ((called = true), new Response(packBody(other)))) as typeof fetch, "http://hub.example.test");
      expect(called).toBe(false);
      expect(holder.get()?.kid).toBe(hub.kid);
    });

    it("refuses an issuer change once a key is cached, but follows a kid rotation under the same issuer", async () => {
      const { holder, hub } = await fresh();
      const next = keypair();
      await refresh(holder, okFetch(packBody(next, "other-pack")));
      expect(holder.get()).toMatchObject({ iss: "demo-pack", kid: hub.kid });
      await refresh(holder, okFetch(packBody(next)));
      expect(holder.get()?.kid).toBe(next.kid);
      expect(new SigningKeyHolder(holder.dir).get()?.kid).toBe(next.kid); // persisted
    });

    it("runs one refresh at a time", async () => {
      const { holder, hub } = await fresh();
      let calls = 0;
      const slow = (async () => ((calls += 1), await new Promise((r) => setTimeout(r, 30)), new Response(packBody(hub)))) as typeof fetch;
      await Promise.all([refresh(holder, slow), refresh(holder, slow)]);
      expect(calls).toBe(1);
    });
  });
});

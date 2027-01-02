/** Token auth: bearer required, identity from the token (forged actor ignored), pairing, revocation (incl. SSE close), CLI. The old shared API key (HUBD_API_KEY / X-API-Key) is gone and must be rejected. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedFixture, FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { main, parseArgs } from "../../cli/cli.js";
import { createTokenStore, PAIRING_TTL_MS, scopeOfRecord, tryBreakStaleLock } from "./auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { loadOrCreateSigningKey, signingKeyFile } from "../../adapters/signing-key.js";
import { PairResponseSchema } from "@wolfpack/protocol";
import { signToken } from "./signed-token.js";
import { mintOperatorToken, registerWolfOnHost } from "../../testing/tokens.js";

let dir = "";
let clock = Date.now();
let featureId = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
// The removed actor header, kept only so the negative tests can forge it: hubd must ignore it (it is no longer exported from @wolfpack/protocol).
const ACTOR_HEADER = "X-Wolfpack-Actor";
const OLD_KEY = "legacy-key-0123456789"; // what the removed shared key looked like: must never authenticate
const CON = { kind: "console" } as const;
const asOp = JSON.stringify({ id: "forged-operator", kind: "operator" });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-auth-"));
  featureId = seedFixture(dir).feature.id;
  clock = Date.now();
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 50, now: () => clock });
  store = createTokenStore(dir, () => clock);
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const pairVia = async (
  body: Record<string, unknown>,
  code = store.mintPairingCode({ kind: (body.kind as "console") ?? "console", hostId: body.hostId as string | undefined }).code,
) => fetch(`${hub.url}/v1/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, ...body }) });
async function mint(kind: "console" | "worker" | "browser", extra: Record<string, unknown> = {}) {
  const r = await pairVia({ label: "dev", kind, ...extra });
  expect(r.status).toBe(200);
  return (await r.json()) as { token: string; tokenId: string };
}
const bearer = (t: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${t}`, ...extra });
const createWork = (headers: Record<string, string>) =>
  fetch(`${hub.url}/v1/work`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", partOf: featureId, successCriteria: "ok" }),
  });

describe("hubd token auth", () => {
  it("401 for a missing, malformed or unknown token on every route (pair excepted)", async () => {
    for (const h of [{}, { Authorization: "Bearer nope" }, { Authorization: "Basic abc" }, { "X-API-Key": OLD_KEY }]) {
      const r = await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: h });
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe("unauthenticated");
    }
    expect((await fetch(`${hub.url}/v1/events`)).status).toBe(401);
    expect((await fetch(`${hub.url}/v1/nothing`)).status).toBe(401);
  });

  it("never authenticates from a cookie (the console mirrors its token into a cookie; only the Authorization bearer counts, relay.ts also drops Cookie)", async () => {
    const { token } = await mint("browser");
    for (const name of ["wolfpack_hub_token", "__Host-wolfpack_hub_token", "token", "session"]) {
      const r = await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: { Cookie: `${name}=${token}` } });
      expect(r.status, name).toBe(401);
    }
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: { Authorization: `Bearer ${token}` } })).status).toBeLessThan(400);
  });

  it("pairing: code is single-use, expires, and the store keeps only hashes", async () => {
    const { code } = store.mintPairingCode(CON);
    const ok = await pairVia({ label: "laptop", kind: "console" }, code);
    expect(ok.status).toBe(200);
    const { token, tokenId } = await ok.json();
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect((await pairVia({ label: "laptop", kind: "console" }, code)).status).toBe(401); // used
    expect((await pairVia({ label: "x", kind: "console" }, "bogus")).status).toBe(401);
    const raw = readFileSync(store.file, "utf8");
    expect(raw).not.toContain(token);
    expect(raw).not.toContain(code);
    expect(store.list().map((t) => t.id)).toEqual([tokenId]);
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(token) })).status).toBe(200);
  });

  it("a pairing code is valid just under 10 minutes and expired just over (hub and store share the clock)", async () => {
    const a = store.mintPairingCode(CON).code;
    clock += PAIRING_TTL_MS - 1000;
    expect((await pairVia({ label: "x", kind: "console" }, a)).status).toBe(200);
    const b = store.mintPairingCode(CON).code;
    clock += PAIRING_TTL_MS + 1000;
    expect((await pairVia({ label: "x", kind: "console" }, b)).status).toBe(401);
  });

  it("redeeming the same code in parallel gives exactly one 200", async () => {
    const { code } = store.mintPairingCode(CON);
    const rs = await Promise.all(Array.from({ length: 8 }, () => pairVia({ label: "p", kind: "console" }, code)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 401)).toHaveLength(7);
    expect(store.list()).toHaveLength(1);
  });

  it("concurrent store writers from two instances lose nothing (pair, redeem, revoke)", async () => {
    const other = createTokenStore(dir, () => clock);
    const codes = Array.from({ length: 6 }, (_, i) => (i % 2 ? store : other).mintPairingCode(CON).code);
    const ids = codes.map((c, i) => (i % 2 ? other : store).redeem(c, "d", "console").tokenId);
    expect(
      store
        .list()
        .map((t) => t.id)
        .sort(),
    ).toEqual([...ids].sort());
    other.revoke(ids[0]!);
    store.redeem(store.mintPairingCode(CON).code, "d", "console");
    expect(store.list().map((t) => t.id)).not.toContain(ids[0]);
    expect(store.list()).toHaveLength(6);
  });

  it("a revoke from a second store between verify and touch never brings the token back; lastUsedAt stays out of tokens.json", async () => {
    const { token, tokenId } = await mint("console");
    const rec = store.verify(token)!;
    createTokenStore(dir).revoke(tokenId); // the CLI, another process
    store.touch(rec.id);
    store.flush();
    expect(store.verify(token)).toBeUndefined();
    expect(store.ids()).toEqual([]);
    expect(readFileSync(store.file, "utf8")).not.toContain("lastUsedAt");
    // and a live token's use shows in `tokens list` via last-used.json
    const b = await mint("console");
    store.touch(b.tokenId);
    store.flush();
    expect(readFileSync(store.lastUsedFile, "utf8")).toContain(b.tokenId);
    expect(
      createTokenStore(dir)
        .list()
        .find((t) => t.id === b.tokenId)?.lastUsedAt,
    ).not.toBeNull();
  });

  it("50 requests with one token write last-used.json nothing until the flush, then once", async () => {
    const { token, tokenId } = await mint("console");
    for (let i = 0; i < 50; i++) store.touch(store.verify(token)!.id);
    expect(existsSync(store.lastUsedFile)).toBe(false); // debounced: no per-request write
    store.flush(); // hub shutdown
    expect(Object.keys(JSON.parse(readFileSync(store.lastUsedFile, "utf8")))).toEqual([tokenId]);
  });

  it("a corrupt tokens.json is 401 (not 500) for bearers, and is not overwritten by writers", async () => {
    const { token } = await mint("console");
    writeFileSync(store.file, "{not json");
    const r = await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(token) });
    expect(r.status).toBe(401);
    expect(() => store.mintPairingCode(CON)).toThrow();
    expect(readFileSync(store.file, "utf8")).toBe("{not json");
  });

  it("a failed redeem does not rewrite tokens.json; repeated failures are limited with 429", async () => {
    await mint("console");
    const before = readFileSync(store.file, "utf8");
    const mtime = statSync(store.file).mtimeMs;
    for (let i = 0; i < 10; i++) expect((await pairVia({ label: "x", kind: "console" }, `bad-${i}`)).status).toBe(401);
    expect(readFileSync(store.file, "utf8")).toBe(before);
    expect(statSync(store.file).mtimeMs).toBe(mtime);
    const limited = await pairVia({ label: "x", kind: "console" }, "bad-again");
    expect(limited.status).toBe(429);
    expect(limited.status).toBeGreaterThanOrEqual(400);
    // a valid code is refused too while limited, and works after the window
    clock += 61_000;
    expect((await pairVia({ label: "x", kind: "console" })).status).toBe(200);
  });

  it("a refused redeem is logged with the reason (never the code); the 429 branch is logged too", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect((await pairVia({ label: "x", kind: "browser" }, "secret-code-123")).status).toBe(401);
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.find((l) => l.startsWith("hubd: pairing redeem refused"))).toMatch(/reason=unknown, used or expired pairing code kind=browser remote=\S+/);
      expect(lines.join("\n")).not.toContain("secret-code-123");
      for (let i = 0; i < 9; i++) await pairVia({ label: "x", kind: "browser" }, `bad-${i}`);
      expect((await pairVia({ label: "x", kind: "browser" }, "bad-more")).status).toBe(429);
      expect(log.mock.calls.map((c) => String(c[0])).some((l) => /^hubd: pairing redeem rate-limited remote=\S+/.test(l))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("an unauthenticated wrong method is 401, not 405", async () => {
    expect((await fetch(`${hub.url}/v1/work/x/record`, { method: "DELETE" })).status).toBe(401);
    expect((await fetch(`${hub.url}/v1/events`, { method: "POST" })).status).toBe(401);
  });

  const lastLedgerEvent = () =>
    readFileSync(join(dir, "ledger", "work-events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .at(-1);
  it("a token-authenticated work write is attributed on the ledger event itself (by/tokenId), with no side log", async () => {
    const con = await mint("console");
    const r = await createWork(bearer(con.token));
    expect(r.status).toBe(201);
    expect(lastLedgerEvent()).toMatchObject({ type: "work.created", by: "owner", tokenId: con.tokenId });
    expect(existsSync(join(dir, "auth", "attribution.jsonl"))).toBe(false);
  });

  it("a worker pairing needs a hostId; it is stored on the token and the worker acts as that host", async () => {
    expect(() => store.mintPairingCode({ kind: "worker" })).toThrow(/hostId/); // a worker code is minted for a host
    expect(() => store.mintPairingCode({ kind: "console", hostId: "x" })).toThrow(/worker/);
    const { token, tokenId } = await mint("worker", { hostId: "my-hub" });
    expect(store.list().find((x) => x.id === tokenId)).toMatchObject({ kind: "worker", hostId: "my-hub" });
    const id = hub.authenticate({ headers: { authorization: `Bearer ${token}` } } as never);
    expect(id).toMatchObject({ tokenId, kind: "worker", hostId: "my-hub" });
  });

  it("identity comes from the token: a forged X-Wolfpack-Actor is ignored", async () => {
    const worker = await mint("worker", { hostId: "my-hub" });
    // a worker token asserting operator is still a wolf: pack machine writes are owner-only
    const forged = await fetch(`${hub.url}/v1/machines`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(worker.token, { [ACTOR_HEADER]: asOp }) },
      body: JSON.stringify({ name: "forged" }),
    });
    expect(forged.status).toBe(403);
    // and kb commits (operator only) too
    const kb = await fetch(`${hub.url}/v1/kb/commits`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(worker.token, { [ACTOR_HEADER]: asOp }) },
      body: JSON.stringify({ changes: [] }),
    });
    expect(kb.status).toBe(403);
    // a console token needs no actor header at all, and a malformed one is ignored
    const con = await mint("console");
    expect((await createWork(bearer(con.token))).status).toBe(201);
    expect((await createWork(bearer(con.token, { [ACTOR_HEADER]: "{not json" }))).status).toBe(201);
    const asWolf = JSON.stringify({ id: "some-wolf", kind: "wolf" });
    const r = await createWork(bearer(con.token, { [ACTOR_HEADER]: asWolf }));
    expect(r.status).toBe(201);
    const ledger = readFileSync(join(dir, "ledger", "work-events.jsonl"), "utf8");
    expect(ledger).not.toContain("some-wolf");
  });

  it("revocation: the revoked token is 401 at once, without a restart", async () => {
    const a = await mint("console");
    const b = await mint("console");
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(a.token) })).status).toBe(200);
    expect(createTokenStore(dir).revoke(a.tokenId)).toBe(true); // as the CLI does, from another store instance
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(a.token) })).status).toBe(401);
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(b.token) })).status).toBe(200);
  });

  it("revocation closes an open SSE stream and fires onRevoke", async () => {
    const a = await mint("console");
    const seen: string[] = [];
    hub.onRevoke((id) => seen.push(id));
    const res = await fetch(`${hub.url}/v1/events`, { headers: bearer(a.token) });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // ": connected"
    const closed = (async () => {
      try {
        while (!(await reader.read()).done);
      } catch {
        /* reset also counts as closed */
      }
      return true;
    })();
    store.revoke(a.tokenId);
    expect(await Promise.race([closed, new Promise((r) => setTimeout(() => r("open"), 3000))])).toBe(true);
    expect(seen).toEqual([a.tokenId]);
  });

  it("X-API-Key never authenticates, with or without an actor header; hub.authenticate sees no identity", async () => {
    const forged = { [ACTOR_HEADER]: asOp };
    for (const h of [{ "X-API-Key": OLD_KEY }, { "X-API-Key": OLD_KEY, ...forged }, forged]) {
      expect((await createWork(h)).status).toBe(401);
      expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: h })).status).toBe(401);
      expect(
        (
          await fetch(`${hub.url}/v1/machines`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...h },
            body: JSON.stringify({ name: "forged" }),
          })
        ).status,
      ).toBe(401);
    }
    expect(hub.authenticate({ headers: { "x-api-key": OLD_KEY } } as never)).toBeNull();
    expect(hub.authenticate({ headers: {} } as never)).toBeNull();
  });

  it("a bad bearer is 401 even next to an X-API-Key", async () => {
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: { Authorization: "Bearer bad", "X-API-Key": OLD_KEY } })).status).toBe(401);
    expect(hub.authenticate({ headers: { authorization: "Bearer bad", "x-api-key": OLD_KEY } } as never)).toBeNull();
  });

  it("the code fixes kind and hostId: a mismatch is 401 (and does not consume the code), a match or omission works", async () => {
    const { code } = store.mintPairingCode({ kind: "worker", hostId: "my-hub" });
    expect((await pairVia({ label: "w", kind: "console" }, code)).status).toBe(401);
    expect((await pairVia({ label: "w", kind: "worker", hostId: "howler" }, code)).status).toBe(401); // cannot choose another host
    expect((await pairVia({ label: "w", hostId: "howler" }, code)).status).toBe(401);
    const ok = await pairVia({ label: "w" }, code); // omitted: taken from the code
    expect(ok.status).toBe(200);
    const { tokenId } = (await ok.json()) as { tokenId: string };
    expect(store.list().find((t) => t.id === tokenId)).toMatchObject({ kind: "worker", hostId: "my-hub" });
  });

  it("CLI pair: --kind is required, worker needs --host-id, others refuse it", () => {
    expect(() => parseArgs(["pair", "--data-dir", "/d"])).toThrow(/--kind/);
    expect(() => parseArgs(["pair", "--kind", "worker", "--data-dir", "/d"])).toThrow(/--host-id/);
    expect(() => parseArgs(["pair", "--kind", "console", "--host-id", "x", "--data-dir", "/d"])).toThrow(/only for --kind worker/);
    expect(parseArgs(["pair", "--kind", "worker", "--host-id", "my-hub", "--data-dir", "/d"])).toMatchObject({ kind: "worker", hostId: "my-hub" });
  });

  it("a worker token's tokenId and hostId land on the ledger event", async () => {
    const w = await mint("worker", { hostId: "my-hub" });
    // A worker token acts only as a registered wolf with a write role: howler (the fixture's assignee) lives on my-hub.
    await registerWolfOnHost(hub, bearer(mintOperatorToken(dir)), "howler", "my-hub");
    expect((await createWork(bearer(w.token))).status).toBe(201);
    expect(lastLedgerEvent()).toMatchObject({ tokenId: w.tokenId, hostId: "my-hub", by: "howler" });
  });

  describe("token store lock", () => {
    const lockPath = () => {
      mkdirSync(join(dir, "auth"), { recursive: true });
      return `${store.file}.lock`;
    };
    const old = (f: string) => utimesSync(f, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

    it("a fresh lock held by someone else means `busy` at once (injectable wait), through the hub and the store", async () => {
      writeFileSync(lockPath(), "someone-else");
      const t0 = Date.now();
      const impatient = createTokenStore(dir, () => clock, { waitMs: 0 });
      expect(() => impatient.mintPairingCode(CON)).toThrow(/locked/);
      const r = await pairVia({ label: "x", kind: "console" }, "x"); // the hub fails fast too (authLockWaitMs 0): 409 busy, no stall
      expect(r.status).toBe(409);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(readFileSync(lockPath(), "utf8")).toBe("someone-else"); // not stolen, not removed
    });

    it("a stale lock (old mtime) is broken and the write succeeds", () => {
      writeFileSync(lockPath(), "dead-holder");
      old(lockPath());
      const c = createTokenStore(dir, () => clock, { waitMs: 0 }).mintPairingCode(CON);
      expect(c.code).toBeTruthy();
      expect(existsSync(lockPath())).toBe(false); // released
    });

    it("hub redeem is busy (409, retryable) while another process holds a fresh lock", async () => {
      const { code } = store.mintPairingCode(CON);
      writeFileSync(lockPath(), "someone-else");
      const r = await pairVia({ label: "x", kind: "console" }, code);
      expect(r.status).toBe(409);
      expect(r.status).toBeGreaterThanOrEqual(400);
      rmSync(lockPath());
      expect((await pairVia({ label: "x", kind: "console" }, code)).status).toBe(200); // the code survived
    });

    it("two waiters racing on a stale lock: exactly one breaks it", () => {
      writeFileSync(lockPath(), "dead-holder");
      old(lockPath());
      const results = [tryBreakStaleLock(lockPath(), 10_000), tryBreakStaleLock(lockPath(), 10_000)];
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(existsSync(lockPath())).toBe(false);
    });

    it("breaking a lock that turns out fresh puts it back", () => {
      writeFileSync(lockPath(), "live-holder"); // fresh: not stale
      expect(tryBreakStaleLock(lockPath(), 10_000)).toBe(false);
      expect(readFileSync(lockPath(), "utf8")).toBe("live-holder");
    });

    it("release only removes a lock that still holds our nonce", () => {
      const s2 = createTokenStore(dir, () => clock, { waitMs: 0 });
      // another process replaced our lock mid-operation (we were judged stale): its lock must survive our release
      let swapped = false;
      s2.withLockForTest(() => {
        rmSync(lockPath());
        writeFileSync(lockPath(), "other-nonce");
        swapped = true;
      });
      expect(swapped).toBe(true);
      expect(readFileSync(lockPath(), "utf8")).toBe("other-nonce");
    });
  });

  it("flush does not wipe last-used.json while tokens.json is corrupt", async () => {
    const { tokenId } = await mint("console");
    store.touch(tokenId);
    store.flush();
    const before = readFileSync(store.lastUsedFile, "utf8");
    expect(before).toContain(tokenId);
    writeFileSync(store.file, "{corrupt");
    store.touch(tokenId);
    store.flush();
    expect(readFileSync(store.lastUsedFile, "utf8")).toBe(before);
  });

  it("CLI: pair prints a code that pairs; tokens list never shows secrets; tokens revoke removes", async () => {
    const out: string[] = [];
    await main(["pair", "--kind", "browser", "--data-dir", dir], {}, (m) => out.push(m));
    const code = /pairing code: (\S+)/.exec(out.join("\n"))![1]!;
    const { token, tokenId } = await (await pairVia({ label: "cli", kind: "browser" }, code)).json();
    out.length = 0;
    await main(["tokens", "list", "--data-dir", dir], {}, (m) => out.push(m));
    expect(out.join("\n")).toContain(tokenId);
    expect(out.join("\n")).not.toContain(token);
    await main(["tokens", "revoke", tokenId, "--data-dir", dir], {}, () => {});
    await expect(main(["tokens", "revoke", tokenId, "--data-dir", dir], {}, () => {})).rejects.toThrow(/no token/);
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: bearer(token) })).status).toBe(401);
  });

  it("CLI: pair --owner and tokens owner set, clear and list the owner flag; a worker token is refused", async () => {
    const lines = async (args: string[]) => {
      const o: string[] = [];
      await main([...args, "--data-dir", dir], {}, (m) => o.push(m));
      return o.join("\n");
    };
    const code = /pairing code: (\S+)/.exec(await lines(["pair", "--kind", "console", "--owner"]))![1]!;
    const a = await (await pairVia({ label: "boss", kind: "console" }, code)).json();
    const b = await mint("browser");
    const w = await mint("worker", { hostId: "vps-1" });
    const row = async (id: string) => (await lines(["tokens", "list"])).split("\n").find((l) => l.startsWith(id))!;
    expect(await row(a.tokenId)).toContain("isOwner=true");
    expect(await row(b.tokenId)).not.toContain("isOwner"); // a token without the flag (as every old record) lists and loads fine
    await lines(["tokens", "owner", b.tokenId]);
    expect(await row(b.tokenId)).toContain("isOwner=true");
    await lines(["tokens", "owner", b.tokenId, "--unset"]);
    expect(await row(b.tokenId)).not.toContain("isOwner");
    await expect(lines(["tokens", "owner", w.tokenId])).rejects.toThrow(/worker/);
  });

  it("CLI: tokens owner --token-file promotes the token whose secret is in the file, by hash and not by label; unknown, worker and unreadable files fail", async () => {
    const lines = async (args: string[]) => {
      const o: string[] = [];
      await main([...args, "--data-dir", dir], {}, (m) => o.push(m));
      return o.join("\n");
    };
    const mineRes = await pairVia({ label: "wolf", kind: "console" });
    const mine = (await mineRes.json()) as { token: string; tokenId: string };
    const twin = await mint("console", { label: "wolf" }); // same label, different secret
    const w = await mint("worker", { hostId: "vps-1" });
    const file = (secret: string) => {
      const p = join(dir, `secret-${secret.slice(0, 6)}.json`);
      writeFileSync(p, JSON.stringify({ token: secret }));
      return p;
    };
    const row = async (id: string) => (await lines(["tokens", "list"])).split("\n").find((l) => l.startsWith(id))!;
    expect(await lines(["tokens", "owner", "--token-file", file(mine.token)])).toContain("promoted");
    expect(await row(mine.tokenId)).toContain("isOwner=true");
    expect(await row(twin.tokenId)).not.toContain("isOwner");
    expect(await lines(["tokens", "owner", "--token-file", file(mine.token)])).toContain("already");
    await expect(lines(["tokens", "owner", "--token-file", file("not-a-known-secret")])).rejects.toThrow(/no token with that secret/);
    await expect(lines(["tokens", "owner", "--token-file", file(w.token)])).rejects.toThrow(/worker/);
    await expect(lines(["tokens", "owner", "--token-file", join(dir, "missing.json")])).rejects.toThrow(/cannot read a token/);
    await expect(lines(["tokens", "owner", "--token-file", file(mine.token), "--unset"])).rejects.toThrow(/only promotes/);
    await expect(lines(["tokens", "owner", twin.tokenId, "--token-file", file(mine.token)])).rejects.toThrow(/not both/);
    expect(await row(twin.tokenId)).not.toContain("isOwner");
  });
});

describe("hub-signed device tokens (work-wolfpack-ZDgJeBQ)", () => {
  const list = (t: string) => fetch(`${hub.url}/v1/tokens`, { headers: bearer(t) });
  const pairSigned = async () => {
    const { code } = store.mintPairingCode({ kind: "console", signed: true });
    return (await (await pairVia({ label: "signed-dev", kind: "console" }, code)).json()) as {
      token: string;
      tokenId: string;
      signedToken: string;
      kid: string;
      publicKey: string;
    };
  };

  it("a signed pairing returns a signed token next to the opaque one; both authenticate; revoking the device kills both; an unflagged pairing stays opaque-only", async () => {
    const plain = await mint("console");
    expect(plain).not.toHaveProperty("signedToken");
    const paired = await pairSigned();
    expect(paired.signedToken.startsWith("wpt1.")).toBe(true);
    expect((await list(paired.token)).status).toBe(200);
    expect((await list(paired.signedToken)).status).toBe(200);
    expect(paired.kid).toMatch(/^[0-9a-f]{16}$/); // the pairing hands the device the public key to cache
    expect(paired.publicKey).toContain("BEGIN PUBLIC KEY");
    expect(PairResponseSchema.safeParse(paired).success).toBe(true); // the worker parses this body
    store.revoke(paired.tokenId);
    expect((await list(paired.signedToken)).status).toBe(401);
    expect((await list(paired.token)).status).toBe(401);
    expect((await list(plain.token)).status).toBe(200);
  });

  it("signs the scope the hub gives the device: owner for an owner code, device otherwise, and machine for a worker", () => {
    const scopeOf = (given: Parameters<typeof store.mintPairingCode>[0]) => {
      const { signedToken } = store.redeem(store.mintPairingCode({ ...given, signed: true }).code, "d");
      return JSON.parse(Buffer.from(signedToken!.split(".")[1]!, "base64url").toString()).scope;
    };
    expect(scopeOf({ kind: "console", isOwner: true })).toBe("owner");
    expect(scopeOf({ kind: "console" })).toBe("device");
    expect(scopeOf({ kind: "worker", hostId: "box-1" })).toBe("machine:box-1");
  });

  it("marking a device issued with device scope makes it an owner, and unmarking ends that", async () => {
    const t = store.issue("device", "phone");
    const ownerOnly = () => fetch(`${hub.url}/v1/send-keys`, { headers: bearer(t.token) });
    expect((await ownerOnly()).status).toBe(403);
    store.setOwner(t.tokenId, true);
    expect((await ownerOnly()).status).toBe(200);
    store.setOwner(t.tokenId, false);
    expect((await ownerOnly()).status).toBe(403);
  });

  it("the owner flag never lifts a machine or wolf scope", () => {
    for (const scope of ["machine:box-1", "wolf:howler@box-1"]) expect(scopeOfRecord({ kind: "worker", hostId: "box-1", scope, isOwner: true })).toBe(scope);
    expect(scopeOfRecord({ kind: "worker", hostId: "box-1", isOwner: true })).toBe("machine:box-1");
  });

  it("refuses a signed token past its 72 hours while the opaque token keeps working", async () => {
    const paired = await pairSigned();
    clock += 73 * 3_600_000;
    expect((await list(paired.signedToken)).status).toBe(401);
    expect((await list(paired.token)).status).toBe(200);
  });

  it("a signed-looking bearer is 401 and leaves the key published at startup untouched; a validly signed token for an unknown device is 401", async () => {
    // test-change: hubd now creates the key at startup (it publishes the public half into pack.yaml), so the key file exists before the request.
    const before = readFileSync(signingKeyFile(dir), "utf8");
    expect(statSync(signingKeyFile(dir)).mode & 0o777).toBe(0o600); // created once at startup, private
    expect((await list("wpt1.e30.AAAA")).status).toBe(401);
    expect(readFileSync(signingKeyFile(dir), "utf8")).toBe(before);
    expect(loadOrCreateSigningKey(dir).kid).toBe(JSON.parse(before).kid); // reused, never regenerated
    const key = loadOrCreateSigningKey(dir);
    const ghost = signToken(key, { iss: "default", sub: "tok-nobody", scope: "device", jti: "j", now: clock }).token;
    expect((await list(ghost)).status).toBe(401);
  });

  it('an empty pack id falls back to "default": a signed pairing still succeeds and its token authenticates', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "hubd-auth-emptypack-"));
    const hub2 = await createHubServer({ dataDir: dir2, port: 0, authPollMs: 50, now: () => clock, packId: "" });
    try {
      const { code } = createTokenStore(dir2, () => clock).mintPairingCode({ kind: "console", signed: true });
      const r = await fetch(`${hub2.url}/v1/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, label: "d", kind: "console" }),
      });
      expect(r.status).toBe(200);
      const { signedToken } = (await r.json()) as { signedToken: string };
      expect((await fetch(`${hub2.url}/v1/tokens`, { headers: bearer(signedToken) })).status).toBe(200);
    } finally {
      await hub2.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("a corrupt key file is 401 on a signed bearer, and a failed signed pairing does not consume the code", async () => {
    // test-change: the hub caches the key it creates at startup, so the corrupt file is in place BEFORE a second hub starts on this dir.
    const dir3 = mkdtempSync(join(tmpdir(), "hubd-auth-corrupt-"));
    mkdirSync(join(dir3, "auth"), { recursive: true });
    writeFileSync(signingKeyFile(dir3), "not json");
    const hub3 = await createHubServer({ dataDir: dir3, port: 0, authPollMs: 50, now: () => clock });
    try {
      const store3 = createTokenStore(dir3, () => clock);
      const via = (code: string) =>
        fetch(`${hub3.url}/v1/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, label: "d", kind: "console" }),
        });
      expect((await fetch(`${hub3.url}/v1/tokens`, { headers: bearer("wpt1.e30.AAAA") })).status).toBe(401);
      const { code } = store3.mintPairingCode({ kind: "console", signed: true });
      expect((await via(code)).status).not.toBe(200);
      rmSync(signingKeyFile(dir3));
      expect((await via(code)).status).toBe(200);
    } finally {
      await hub3.close();
      rmSync(dir3, { recursive: true, force: true });
    }
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal as sealText, signInSealContext } from "@wolfpack/client/runtime";
import { signInFailureCause, type ConnectionFailureReason } from "@wolfpack/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The built gateway, so that its errors are the same class as the ones wolfd checks for.
import { tokenKeeperOn } from "../../../../gateway/dist/oauth/renewal.js";
import { finishSignInOn, startSignInOn } from "../../../../gateway/dist/oauth/sign-in.js";
import { revokeTokenOn } from "../../../../gateway/dist/oauth/tokens.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { fakeHub } from "./__fixtures__/hub.js";
import { testOptions } from "./__fixtures__/options.js";
import { fakeService, signInAt, signInState, type SignInState } from "./__fixtures__/service.js";
import { createConnections, type Connections } from "./connections.js";
import type { OAuthPort } from "./sign-ins.js";

let den = "";
let hub: Awaited<ReturnType<typeof fakeHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let auth: SignInState;
let logs: string[];
let running: Connections[] = [];
let pasted: string[] = [];
let nth = 0;

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "wolfd-signin-"));
  hub = await fakeHub();
  service = await fakeService();
  auth = service.state.signIn = signInState();
  logs = [];
  pasted = [];
  nth = 0;
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((c) => c.stop()));
  const said = JSON.stringify([logs, hub.acks, hub.statuses]);
  for (const secret of ["access-secret", "refresh-secret", "code-secret", ...pasted, den]) expect(said).not.toContain(secret);
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

function wolfd(overrides: Partial<OAuthPort> = {}): Connections {
  const { network } = service;
  const oauth: OAuthPort = {
    startSignIn: (options) => startSignInOn(network, options),
    finishSignIn: (attempt, text, limits) => finishSignInOn(network, attempt, text, limits),
    revokeToken: (session, token, hint, limits) => revokeTokenOn(network, session, token, hint, limits),
    tokenKeeper: (store) => tokenKeeperOn(network, store),
    ...overrides,
  };
  const c = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
      seal,
      log: (l) => logs.push(l),
      connect: service.connect,
      oauth,
    }),
  );
  running.push(c);
  return c;
}

const target = (changeId: string) => ({ connectionId: "cn-a", changeId, service: "other", url: service.url, privateOrigin: service.origin });
const lastAck = () => hub.acks.at(-1)?.body as { ok: boolean; reason?: string; signIn?: { authorizeUrl: string; expiresAt: string } };
const record = () => join(den, "connections", "cn-a.json");
const tokenFile = () => join(den, "connections", "tokens", "cn-a.json");
const stored = () => JSON.parse(readFileSync(tokenFile(), "utf8")).tokens.accessToken as string;

async function start(c: Connections) {
  const changeId = `ch-start-${++nth}`;
  hub.changes.push({ kind: "sign_in_start", ...target(changeId) });
  hub.rules = [{ id: "cn-a", service: "other", allow: [] }];
  await c.sync();
  return { attemptId: changeId, offer: lastAck().signIn! };
}

async function finishChange(attemptId: string, text: string) {
  pasted.push(text);
  const changeId = `ch-finish-${++nth}`;
  const context = signInSealContext({ wolf: "w1", changeId, attemptId, connectionId: "cn-a", url: service.url, privateOrigin: service.origin });
  const sealed = await sealText(hub.publicKeys.at(-1)!, { ...context, key: text, issuedAt: Date.now() });
  return { kind: "sign_in_finish", ...target(changeId), attemptId, sealed };
}

async function finish(c: Connections, attemptId: string, text: string) {
  hub.changes.push(await finishChange(attemptId, text));
  await c.sync();
  return lastAck();
}

async function signIn(c: Connections) {
  const { attemptId, offer } = await start(c);
  const text = signInAt(auth, offer.authorizeUrl, service.origin);
  return { attemptId, text, ack: await finish(c, attemptId, text) };
}

async function signedIn(overrides: Partial<OAuthPort> = {}) {
  const c = wolfd(overrides);
  await c.sync();
  expect((await signIn(c)).ack).toEqual({ ok: true });
  return c;
}

async function call(c: Connections) {
  const [read] = await c.tools("cn-a");
  return c.call("cn-a", "read", {}, { rule: { allow: true, definitionHash: read!.hash }, blocked: [] });
}

async function change(c: Connections, kind: "sign_out" | "disconnect", changeId = `ch-remove-${++nth}`) {
  hub.changes.push({ kind, connectionId: "cn-a", changeId });
  await c.sync();
  return lastAck();
}

describe("browser sign-in on the wolf", () => {
  it("signs in from start to a tool call", async () => {
    const c = wolfd();
    await c.sync();
    const { attemptId, offer } = await start(c);
    expect(Date.parse(offer.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(await finish(c, attemptId, signInAt(auth, offer.authorizeUrl, service.origin))).toEqual({ ok: true });
    expect(await call(c)).toMatchObject({ status: "done", text: "data" });
    expect(readFileSync(record(), "utf8")).not.toContain("secret");
  });

  it("answers a redelivered start with the same address", async () => {
    const c = wolfd();
    await c.sync();
    hub.loseAcks = true;
    hub.changes.push({ kind: "sign_in_start", ...target("ch-s") });
    await expect(c.sync()).rejects.toThrow("fetch failed");
    hub.loseAcks = false;
    await c.sync();
    const started = hub.acks.length;
    const first = lastAck().signIn!;
    hub.changes.push({ kind: "sign_in_start", ...target("ch-s") });
    await c.sync();
    expect([hub.acks.length, lastAck().signIn]).toEqual([started + 1, first]);
    expect(service.state.signIn!.grants).toEqual([]);
  });

  it("refuses an address from another sign-in, and takes a second paste after a wrong one", async () => {
    const c = wolfd();
    await c.sync();
    const old = await start(c);
    const next = await start(c);
    expect(await finish(c, old.attemptId, signInAt(auth, old.offer.authorizeUrl, service.origin))).toMatchObject({ reason: "stale_sign_in" });
    expect(await finish(c, next.attemptId, "https://wrong.example/?x=1")).toMatchObject({ reason: "wrong_address" });
    expect(auth.grants).toEqual([]);
    expect(await finish(c, next.attemptId, signInAt(auth, next.offer.authorizeUrl, service.origin))).toEqual({ ok: true });
  });

  const code = (error: string) => JSON.stringify({ error, error_description: "server-words" });
  it.each([
    [401, code("invalid_client"), { kind: "client_refused" }],
    [400, code("unauthorized_client"), { kind: "client_refused" }],
    [400, code("invalid_scope"), { kind: "refused", code: "invalid_scope" }],
    [403, code("server-words"), { kind: "refused", code: "HTTP 403" }],
    [503, code("temporarily_unavailable"), { kind: "trouble" }],
    [200, "server-words", { kind: "unusable" }],
    [302, "", { kind: "unusable" }],
    [429, "", { kind: "trouble" }],
  ])("says what went wrong when the token request gets %i %s", async (status, body, cause) => {
    const c = wolfd();
    await c.sync();
    auth.tokenAnswer = { status, body };
    const ack = (await signIn(c)).ack as { ok: boolean; reason: ConnectionFailureReason; message: string };
    expect(ack.reason).toBe("sign_in_refused");
    expect(signInFailureCause(ack)).toEqual(cause);
    expect(JSON.stringify(ack)).not.toContain("server-words");
  });

  it("does not call a compressed token answer a refusal", async () => {
    const c = wolfd();
    await c.sync();
    auth.tokenAnswer = { status: 200, body: "", headers: { "content-encoding": "gzip" } };
    const ack = (await signIn(c)).ack as { ok: boolean; reason: ConnectionFailureReason; message: string };
    expect(signInFailureCause(ack)).toEqual({ kind: "unusable" });
  });

  it.each([
    [503, { kind: "trouble" }],
    [201, { kind: "not_set_up" }],
  ])("says why a sign-in could not start when registering gets %i", async (status, cause) => {
    const c = wolfd();
    await c.sync();
    auth.registerStatus = status;
    await start(c);
    const ack = lastAck() as unknown as { reason: ConnectionFailureReason; message: string };
    expect(ack.reason).toBe("sign_in_refused");
    expect(signInFailureCause(ack)).toEqual(cause);
  });

  it("tells apart an address from another sign-in, a spent code and a sign-in that is no longer open", async () => {
    const c = wolfd();
    await c.sync();
    const cause = () => signInFailureCause(lastAck() as unknown as { reason: ConnectionFailureReason; message: string })?.kind;
    const old = await start(c);
    const next = await start(c);
    await finish(c, old.attemptId, signInAt(auth, old.offer.authorizeUrl, service.origin));
    expect(cause()).toBe("not_open");
    await finish(c, next.attemptId, signInAt(auth, old.offer.authorizeUrl, service.origin));
    expect(cause()).toBe("other_address");
    const last = await start(c);
    auth.tokenAnswer = { status: 400, body: code("invalid_grant") };
    await finish(c, last.attemptId, signInAt(auth, last.offer.authorizeUrl, service.origin));
    expect(cause()).toBe("code_spent");
  });

  it("asks to start again after a restart between start and finish", async () => {
    const c = wolfd();
    await c.sync();
    const { attemptId, offer } = await start(c);
    await c.stop();
    const again = wolfd();
    expect(await finish(again, attemptId, signInAt(auth, offer.authorizeUrl, service.origin))).toMatchObject({ reason: "stale_sign_in" });
    expect(auth.grants).toEqual([]);
  });

  it("acknowledges a second paste of a sign-in that worked without spending a code", async () => {
    const c = wolfd();
    await c.sync();
    const done = await signIn(c);
    await c.stop();
    expect(await finish(wolfd(), done.attemptId, done.text)).toEqual({ ok: true });
    expect(auth.grants).toEqual(["authorization_code"]);
  });

  it("renews an expired token before using it", async () => {
    const c = wolfd();
    await c.sync();
    auth.life = 0.001;
    await signIn(c);
    expect(await call(c)).toMatchObject({ status: "done" });
    expect(auth.grants).toEqual(["authorization_code", "refresh_token"]);
  });

  it("does not finish stopping until a renewal that was sent is saved", async () => {
    const c = wolfd();
    await c.sync();
    auth.life = 0.001;
    await signIn(c);
    let release = () => {};
    auth.holdRefresh = new Promise((done) => (release = done));
    const calling = call(c);
    while (!auth.grants.includes("refresh_token")) await new Promise((done) => setTimeout(done, 5));
    let stopped = false;
    const stopping = c.stop().then(() => (stopped = true));
    expect(await calling).toMatchObject({ status: "not_sent" });
    await new Promise((done) => setTimeout(done, 100));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stored()).toBe("access-secret-2");
  });

  it("renews and lists again after a 401", async () => {
    const c = await signedIn();
    auth.valid.clear();
    expect(await c.tools("cn-a", { fresh: true })).toHaveLength(1);
    expect(stored()).toBe("access-secret-2");
    expect(hub.statuses).toEqual([{ state: "connected" }]);
  });

  it("does not send a tool call twice after a 401, and renews for the next one", async () => {
    const c = await signedIn();
    auth.refuseCalls = true;
    expect(await call(c)).toMatchObject({ status: "not_sent", error: { kind: "wrong_key" } });
    expect(service.state.calls).toBe(1);
    expect(stored()).toBe("access-secret-2");
    expect(hub.statuses).toEqual([]);
  });

  it("reports that a new sign-in is needed, and connected once signed in again", async () => {
    const c = await signedIn();
    auth.valid.clear();
    auth.refuseRefresh = true;
    await expect(c.tools("cn-a", { fresh: true })).rejects.toThrow("sign-in");
    expect(hub.statuses).toMatchObject([{ state: "needs_sign_in" }]);
    await c.stop();
    const again = wolfd();
    expect((await signIn(again)).ack).toEqual({ ok: true });
    expect(await call(again)).toMatchObject({ status: "done" });
  });

  it("keeps the old sign-in working while a new one is under way and when it fails", async () => {
    const c = await signedIn();
    const { attemptId, offer } = await start(c);
    expect(await call(c)).toMatchObject({ status: "done" });
    const text = signInAt(auth, offer.authorizeUrl, service.origin);
    auth.codes.clear();
    expect(await finish(c, attemptId, text)).toMatchObject({ reason: "stale_sign_in" });
    expect(await finish(c, attemptId, text)).toMatchObject({ reason: "stale_sign_in" });
    expect(auth.grants.filter((g) => g === "authorization_code")).toHaveLength(2);
    expect(await call(c)).toMatchObject({ status: "done" });
    expect(stored()).toBe("access-secret-1");
  });

  it("keeps the old sign-in when the new token cannot list the tools", async () => {
    const c = await signedIn();
    const { attemptId, offer } = await start(c);
    service.state.rejected.add("access-secret-2");
    expect(await finish(c, attemptId, signInAt(auth, offer.authorizeUrl, service.origin))).toMatchObject({ reason: "rejected_key" });
    expect(stored()).toBe("access-secret-1");
    expect((await signIn(c)).ack).toEqual({ ok: true });
    expect(stored()).toBe("access-secret-3");
  });

  it("signs out: removes the tokens, revokes them and sends nothing more", async () => {
    const c = await signedIn();
    expect(await change(c, "sign_out")).toEqual({ ok: true });
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
    await expect(c.tools("cn-a")).rejects.toThrow("not connected");
  });

  it("says when the service did not revoke, with the local files gone", async () => {
    const c = await signedIn();
    auth.revokeStatus = 500;
    expect(await change(c, "sign_out")).toMatchObject({ ok: false, reason: "revoke_failed" });
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
  });

  it("leaves a newer sign-in alone when an old sign-out is delivered again", async () => {
    const c = await signedIn();
    await change(c, "sign_out", "ch-out");
    await signIn(c);
    expect(await change(c, "sign_out", "ch-out")).toEqual({ ok: true });
    expect(stored()).toBe("access-secret-2");
    expect(await call(c)).toMatchObject({ status: "done" });
  });

  describe("when the token store fails during a sign-out", () => {
    let fails: "before" | "after" | undefined;
    const failing: Partial<OAuthPort> = {
      tokenKeeper: (store) => {
        const real = tokenKeeperOn(service.network, store);
        return {
          ...real,
          forget: async (id) => {
            if (fails === "before") throw new Error("busy");
            const gone = await real.forget(id);
            if (fails === "after") throw new Error("stopped");
            return gone;
          },
        };
      },
    };
    beforeEach(() => (fails = undefined));

    it("leaves the sign-out unanswered until the tokens are gone and revoked", async () => {
      const c = await signedIn(failing);
      const answered = hub.acks.length;
      fails = "before";
      await change(c, "sign_out");
      expect(hub.acks).toHaveLength(answered);
      fails = undefined;
      await c.sync();
      expect(lastAck()).toEqual({ ok: true });
      expect(auth.revoked).toHaveLength(2);
    });

    it("does not claim a revoke when it stopped after deleting the tokens", async () => {
      const c = await signedIn(failing);
      fails = "after";
      await change(c, "sign_out");
      await c.stop();
      await wolfd().sync();
      expect(lastAck()).toMatchObject({ ok: false, reason: "revoke_failed" });
    });

    it("keeps a sign-in made before the sign-out could finish", async () => {
      const c = await signedIn(failing);
      fails = "before";
      await change(c, "sign_out");
      expect((await signIn(c)).ack).toEqual({ ok: true });
      fails = undefined;
      await c.sync();
      expect(lastAck()).toMatchObject({ ok: false, reason: "revoke_failed" });
      expect(await call(c)).toMatchObject({ status: "done" });
    });
  });

  it("asks for a new sign-in when the renewed token is refused as well", async () => {
    const c = await signedIn();
    for (const n of [1, 2]) service.state.rejected.add(`access-secret-${n}`);
    await expect(c.tools("cn-a", { fresh: true })).rejects.toThrow("sign-in");
    expect(hub.statuses.at(-1)).toMatchObject({ state: "needs_sign_in" });
  });

  it("asks for a new sign-in when calls are refused before and after renewing", async () => {
    const c = await signedIn();
    auth.refuseCalls = true;
    await call(c);
    await call(c);
    expect(auth.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(hub.statuses.at(-1)).toMatchObject({ state: "needs_sign_in" });
  });

  it("renews again when a call is refused after others have worked", async () => {
    const c = await signedIn();
    for (const refuse of [true, false, true]) {
      auth.refuseCalls = refuse;
      await call(c);
    }
    expect(auth.grants).toEqual(["authorization_code", "refresh_token", "refresh_token"]);
    expect(hub.statuses).toEqual([]);
  });

  it("does not claim a revoke the service has no way to make", async () => {
    const c = await signedIn({ revokeToken: async () => false });
    expect(await change(c, "sign_out")).toMatchObject({ ok: false, reason: "revoke_failed" });
  });

  it("does not claim a revoke when the tokens could not be read", async () => {
    const c = await signedIn();
    writeFileSync(tokenFile(), "{", { mode: 0o600 });
    expect(await change(c, "sign_out")).toMatchObject({ ok: false, reason: "revoke_failed" });
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("revokes a first sign-in that cannot list the tools", async () => {
    const c = wolfd();
    await c.sync();
    service.state.rejected.add("access-secret-1");
    expect((await signIn(c)).ack).toMatchObject({ reason: "rejected_key" });
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
  });

  it("says it is connected at the next listing, in case the hub had given up on the sign-in", async () => {
    const c = await signedIn();
    await c.tools("cn-a", { fresh: true });
    expect(hub.statuses).toEqual([{ state: "connected" }]);
  });

  it("takes a disconnect that arrives during a start before the next start", async () => {
    const c = wolfd({
      startSignIn: async (options) => {
        if (!hub.changes.some((x) => x.changeId === "ch-d")) hub.changes.push({ kind: "disconnect", connectionId: "cn-c", changeId: "ch-d" });
        return startSignInOn(service.network, options);
      },
    });
    await c.sync();
    hub.changes.push({ kind: "sign_in_start", ...target("ch-s") }, { kind: "sign_in_start", ...target("ch-t"), connectionId: "cn-b" });
    await c.sync();
    expect(hub.acks.map((a) => a.changeId).slice(0, 3)).toEqual(["ch-s", "ch-d", "ch-t"]);
  });

  it("disconnects with an ok answer even when revoking fails", async () => {
    const c = await signedIn();
    auth.revokeStatus = 500;
    expect(await change(c, "disconnect")).toEqual({ ok: true });
    expect(auth.revoked).toHaveLength(2);
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
  });

  it("refuses a key for a sign-in connection", async () => {
    const c = await signedIn();
    hub.changes.push({ kind: "key", ...target("ch-key"), keyHeader: "Authorization", sealed: "v1.junk" });
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "address_refused" });
    expect(await call(c)).toMatchObject({ status: "done" });
  });

  it("refuses an address the hub would not accept, and still takes the disconnect behind it", async () => {
    const c = wolfd({
      startSignIn: async (options) => {
        const made = await startSignInOn(service.network, options);
        return { ...made, authorizeUrl: `${made.authorizeUrl}#x` };
      },
    });
    await c.sync();
    await start(c);
    expect(lastAck()).toMatchObject({ ok: false, reason: "address_refused" });
    expect(await change(c, "disconnect")).toEqual({ ok: true });
  });

  it("does not let a start the hub answers 400 to block the queue", async () => {
    const c = wolfd();
    await c.sync();
    hub.refuseOffers = true;
    hub.changes.push({ kind: "sign_in_start", ...target("ch-s") }, { kind: "sign_in_start", ...target("ch-t"), connectionId: "cn-b" });
    await c.sync();
    expect(hub.acks.map((a) => [a.changeId, (a.body as { ok: boolean }).ok])).toEqual([
      ["ch-s", false],
      ["ch-t", false],
    ]);
    expect(await change(c, "disconnect")).toEqual({ ok: true });
  });

  const marksFile = () => join(den, "connections", "marks.json");
  const marks = () => JSON.parse(readFileSync(marksFile(), "utf8")) as Record<string, { signedOut?: { changeId: string; revoked?: boolean } }>;
  const blockMarks = () => mkdirSync(`${marksFile()}.tmp`);
  const freeMarks = () => rmSync(`${marksFile()}.tmp`, { recursive: true });
  const fill = (count: number) => {
    const held = existsSync(marksFile()) ? marks() : {};
    const filler = Object.fromEntries(Array.from({ length: count }, (_, i) => [`cn-old-${i}`, { disconnectedAt: 1 }]));
    writeFileSync(marksFile(), JSON.stringify({ ...held, ...filler }), { mode: 0o600 });
  };

  it("removes and revokes the tokens when a disconnect cannot be noted, and reports it", async () => {
    const c = await signedIn();
    blockMarks();
    expect(await change(c, "disconnect", "ch-d")).toMatchObject({ ok: false, reason: "store_failed" });
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
    freeMarks();
    expect(await change(c, "disconnect", "ch-d")).toEqual({ ok: true });
  });

  it("logs that a disconnect could not end the access when the token file cannot be read", async () => {
    const c = await signedIn();
    writeFileSync(tokenFile(), "{", { mode: 0o600 });
    expect(await change(c, "disconnect")).toEqual({ ok: true });
    expect(existsSync(tokenFile())).toBe(false);
    expect(auth.revoked).toEqual([]);
    expect(logs.join("\n")).toContain("the service did not revoke the sign-in of cn-a");
  });

  it("keeps a first sign-in across a restart", async () => {
    const c = await signedIn();
    await c.stop();
    const again = wolfd();
    await again.sync();
    expect(await call(again)).toMatchObject({ status: "done" });
  });

  it("ends the access of a sign-in without the needed permissions, unless an older one works", async () => {
    const c = wolfd();
    await c.sync();
    auth.granted = "other";
    expect((await signIn(c)).ack).toMatchObject({ ok: false, reason: "wrong_permissions" });
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
    auth.granted = undefined;
    expect((await signIn(c)).ack).toEqual({ ok: true });
    auth.granted = "other";
    expect((await signIn(c)).ack).toMatchObject({ ok: false, reason: "wrong_permissions" });
    expect(auth.revoked).toHaveLength(2);
    expect(await call(c)).toMatchObject({ status: "done" });
  });

  it("keeps nothing and ends the access when a first sign-in cannot be saved", async () => {
    const c = wolfd();
    await c.sync();
    const { attemptId, offer } = await start(c);
    blockMarks();
    expect(await finish(c, attemptId, signInAt(auth, offer.authorizeUrl, service.origin))).toMatchObject({ reason: "store_failed" });
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
  });

  it.each(["sign_out", "disconnect"] as const)("removes and revokes the tokens on a %s while marks.json is broken", async (kind) => {
    const c = await signedIn();
    writeFileSync(marksFile(), "{", { mode: 0o600 });
    await change(c, kind);
    expect([existsSync(record()), existsSync(tokenFile())]).toEqual([false, false]);
    expect(auth.revoked.sort()).toEqual(["access-secret-1", "refresh-secret-1"]);
    await expect(c.tools("cn-a")).rejects.toThrow("not connected");
    logs = [];
  });

  it.each([
    ["gone", () => rmSync(marksFile())],
    ["damaged", () => writeFileSync(marksFile(), "{", { mode: 0o600 })],
  ])("claims no revoke for a sign-out that comes twice while marks.json is %s", async (_, spoil) => {
    const failing = { revokeToken: async () => Promise.reject(new Error("no")) };
    const c = await signedIn(failing);
    await c.stop();
    spoil();
    const again = wolfd(failing);
    await again.sync();
    for (const _time of [1, 2]) expect(await change(again, "sign_out", "ch-out")).toMatchObject({ ok: false, reason: "revoke_failed" });
    expect(existsSync(tokenFile())).toBe(false);
    logs = [];
  });

  it("signs in again after a crash between the marks and the record", async () => {
    const c = await signedIn();
    await c.stop();
    rmSync(record());
    const again = wolfd();
    await again.sync();
    expect((await signIn(again)).ack).toEqual({ ok: true });
    await again.stop();
    const third = wolfd();
    await third.sync();
    expect(await call(third)).toMatchObject({ status: "done" });
  });

  it("loads no signed-in connection and starts no sign-in when marks.json is gone", async () => {
    const c = await signedIn();
    await c.stop();
    rmSync(marksFile());
    const again = wolfd();
    await again.sync();
    await expect(again.tools("cn-a")).rejects.toThrow("not connected");
    await start(again);
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed" });
    logs = [];
  });

  it("takes no new sign-in when the marks are full, before any code is exchanged", async () => {
    const c = wolfd();
    await c.sync();
    const { attemptId, offer } = await start(c);
    fill(1000);
    expect(await finish(c, attemptId, signInAt(auth, offer.authorizeUrl, service.origin))).toMatchObject({ reason: "store_failed" });
    await start(c);
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed" });
    expect(auth.grants).toEqual([]);
  });

  it("signs a known connection in again, out and off when the marks are full", async () => {
    const c = await signedIn();
    fill(999);
    expect((await signIn(c)).ack).toEqual({ ok: true });
    expect(await change(c, "sign_out")).toEqual({ ok: true });
    expect(marks()["cn-a"]?.signedOut?.revoked).toBe(true);
    expect((await signIn(c)).ack).toEqual({ ok: true });
    expect(await change(c, "disconnect")).toEqual({ ok: true });
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("does not record a sign-out of an unknown connection when the marks are full", async () => {
    const c = wolfd();
    await c.sync();
    fill(1000);
    expect(await change(c, "sign_out")).toEqual({ ok: true });
    expect(Object.keys(marks())).toHaveLength(1000);
  });

  it("keeps a sign-out under way in full marks while another connection is disconnected", async () => {
    let broken = true;
    const c = await signedIn({
      tokenKeeper: (store) => {
        const real = tokenKeeperOn(service.network, store);
        return { ...real, forget: async (id) => (broken ? Promise.reject(new Error("busy")) : real.forget(id)) };
      },
    });
    fill(999);
    await change(c, "sign_out", "ch-out");
    hub.changes = [{ kind: "disconnect", connectionId: "cn-never", changeId: "ch-never" }];
    await c.sync();
    expect(marks()["cn-a"]?.signedOut).toEqual({ changeId: "ch-out" });
    broken = false;
    expect(await change(c, "sign_out", "ch-out")).toEqual({ ok: true });
  });

  it.each([[{}], [null], [{ changeId: "ch-x", revoked: "yes" }]])("loads nothing when a sign-out mark reads %j", async (signedOut) => {
    const c = await signedIn();
    await c.stop();
    writeFileSync(marksFile(), JSON.stringify({ "cn-a": { signedOut } }), { mode: 0o600 });
    const again = wolfd();
    await again.sync();
    await expect(again.tools("cn-a")).rejects.toThrow("not connected");
    expect(logs.join("\n")).toContain("marks.json has an unexpected shape");
    logs = [];
  });

  it.each([[{ changeId: "ch-x" }], [{ changeId: "ch-x", revoked: false }]])("loads a connection whose sign-out mark reads %j", async (signedOut) => {
    const c = await signedIn();
    await c.stop();
    writeFileSync(marksFile(), JSON.stringify({ "cn-a": { signedOut } }), { mode: 0o600 });
    const again = wolfd();
    await again.sync();
    expect(await call(again)).toMatchObject({ status: "done" });
  });

  it("reads the rules after renewing an expired token, and sends nothing they no longer allow", async () => {
    const c = wolfd();
    await c.sync();
    auth.life = 0.001;
    await signIn(c);
    let grantsAtCheck: string[] = [];
    const recheck = async () => {
      grantsAtCheck = [...auth.grants];
      return undefined;
    };
    const outcome = await c.call("cn-a", "read", {}, { rule: { allow: true, definitionHash: "x" }, blocked: [] }, { recheck });
    expect(outcome).toMatchObject({ status: "not_sent" });
    expect(grantsAtCheck).toEqual(["authorization_code", "refresh_token"]);
    expect(service.state.calls).toBe(0);
  });

  it("does not list again when the connection is signed out during the renewal", async () => {
    let signOut = async () => {};
    const c = await signedIn({
      tokenKeeper: (store) => {
        const real = tokenKeeperOn(service.network, store);
        return {
          ...real,
          accessToken: async (id, options) => {
            const token = await real.accessToken(id, options);
            if (options?.rejected) await signOut();
            return token;
          },
        };
      },
    });
    signOut = async () => void (await change(c, "sign_out"));
    const listed = service.state.listed;
    auth.valid.delete("access-secret-1");
    await expect(c.tools("cn-a", { fresh: true })).rejects.toThrow("the request was cancelled");
    expect(service.state.listed).toBe(listed);
  });
});

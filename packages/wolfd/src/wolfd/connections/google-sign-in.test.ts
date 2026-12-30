import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { googleClientSealContext, seal as sealText, signInSealContext } from "@wolfpack/client/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The built gateway, so that its errors are the same class as the ones wolfd checks for.
import { tokenKeeperOn } from "../../../../gateway/dist/oauth/renewal.js";
import { finishSignInOn, startSignInOn, type SignInStart } from "../../../../gateway/dist/oauth/sign-in.js";
import { revokeTokenOn } from "../../../../gateway/dist/oauth/tokens.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { fakeGoogleApi, GOOGLE_ISSUER, googleUrl, storedSignIn } from "./__fixtures__/google.js";
import { fakeGoogleAuth } from "./__fixtures__/google-auth.js";
import { fakeHub } from "./__fixtures__/hub.js";
import { testOptions } from "./__fixtures__/options.js";
import { createConnections, type Connections } from "./connections.js";
import type { OAuthPort } from "./sign-ins.js";

const ID = "cn-g";
const SECRET = "example-client-secret";
const CLIENT = JSON.stringify({ id: "example-client", secret: SECRET });
const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;
const WANTED = [scope("gmail.readonly"), scope("gmail.drafts"), scope("calendar.events.owned")];
let onResolve: (() => void) | undefined;
const network = { resolve: async () => (onResolve?.(), [{ address: "10.0.0.5", family: 4 }]), dial: () => "127.0.0.1", localAddresses: () => [] };

let den = "";
let hub: Awaited<ReturnType<typeof fakeHub>>;
let google: Awaited<ReturnType<typeof fakeGoogleAuth>>;
let logs: string[];
let thrown: string[];
let running: Connections[] = [];
let attempts: SignInStart["attempt"][];
let clock = 0;
let nth = 0;

const filesOutsideTokens = () =>
  readdirSync(den, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.parentPath.endsWith("tokens"))
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"))
    .join("\n");

beforeEach(async () => {
  onResolve = undefined;
  den = mkdtempSync(join(tmpdir(), "wolfd-google-"));
  hub = await fakeHub();
  google = await fakeGoogleAuth();
  google.granted = WANTED.join(" ");
  logs = [];
  thrown = [];
  attempts = [];
  clock = Date.now();
  nth = 0;
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((c) => c.stop()));
  const said = JSON.stringify([logs, thrown, hub.acks, hub.statuses, hub.catalogues]) + filesOutsideTokens();
  for (const secret of [SECRET, "access-secret", "refresh-secret"]) expect(said).not.toContain(secret);
  await hub.close();
  await google.close();
  rmSync(den, { recursive: true, force: true });
});

const oauth: OAuthPort = {
  async startSignIn(options) {
    if (!("provider" in options)) return startSignInOn(network, options);
    const provider = { ...options.provider, tokenEndpoint: `${google.origin}/token`, revocationEndpoint: `${google.origin}/revoke` };
    const made = await startSignInOn(network, { ...options, provider, approvedPrivateOrigin: google.origin });
    attempts.push(made.attempt);
    return made;
  },
  finishSignIn: (attempt, text, options) =>
    finishSignInOn(network, attempt, text, options).catch((e: Error) => {
      thrown.push(e.message);
      throw e;
    }),
  revokeToken: (session, token, hint, limits) => revokeTokenOn(network, session, token, hint, limits),
  tokenKeeper: (store) => tokenKeeperOn(network, store),
};

async function wolfd(requester?: ReturnType<typeof fakeGoogleApi>["requester"]): Promise<Connections> {
  const c = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
      seal,
      log: (l) => logs.push(l),
      oauth,
      now: () => clock,
      ...(requester && { requester }),
    }),
  );
  running.push(c);
  await c.sync();
  return c;
}

const target = (changeId: string, connectionId = ID, url = googleUrl()) => ({
  connectionId,
  changeId,
  service: "google",
  url,
  privateOrigin: google.origin,
});
const lastAck = () => hub.acks.at(-1)?.body as { ok: boolean; reason?: string; message?: string; signIn?: { authorizeUrl: string } };
const file = (name: string) => join(den, "connections", name);
const stored = () => JSON.parse(readFileSync(file(`tokens/${ID}.json`), "utf8")).tokens.accessToken as string;

async function start(c: Connections, { client = CLIENT as string | null, id = ID, url = googleUrl() } = {}) {
  const changeId = `ch-start-${++nth}`;
  const context = googleClientSealContext({ wolf: "w1", changeId, connectionId: id, url });
  const sealed = client === null ? undefined : await sealText(hub.publicKeys.at(-1)!, { ...context, key: client, issuedAt: clock });
  hub.changes.push({ kind: "sign_in_start", ...target(changeId, id, url), ...(sealed ? { client: sealed } : {}) });
  await c.sync();
  return changeId;
}

async function finish(c: Connections, attemptId: string, extra: { othersUseGoogle?: boolean }) {
  const offer = hub.acks.find((a) => a.changeId === attemptId)!.body as { signIn: { authorizeUrl: string } };
  const state = new URL(offer.signIn.authorizeUrl).searchParams.get("state")!;
  const text = `http://127.0.0.1:47814/?${new URLSearchParams({ code: "example-code", state, iss: GOOGLE_ISSUER })}`;
  const changeId = `ch-finish-${++nth}`;
  const context = signInSealContext({ wolf: "w1", changeId, attemptId, connectionId: ID, url: googleUrl(), privateOrigin: google.origin });
  const sealed = await sealText(hub.publicKeys.at(-1)!, { ...context, key: text, issuedAt: clock });
  hub.changes.push({ kind: "sign_in_finish", ...target(changeId), attemptId, sealed, ...extra });
  await c.sync();
  return lastAck();
}

const signIn = async (c: Connections, extra: { othersUseGoogle?: boolean } = { othersUseGoogle: false }) => finish(c, await start(c), extra);

async function remove(c: Connections, kind: "sign_out" | "disconnect", revoke?: boolean) {
  hub.changes.push({ kind, connectionId: ID, changeId: `ch-remove-${++nth}`, ...(revoke === undefined ? {} : { revoke }) });
  await c.sync();
  return lastAck();
}

describe("signing a wolf in to Google", () => {
  it("tells the hub it understands Google", async () => {
    await wolfd();
    expect(hub.changeQueries.at(-1)).toBe("google=1");
  });

  it("signs in with the owner's client and the chosen permissions", async () => {
    const c = await wolfd();
    const attemptId = await start(c);
    const asked = new URL(lastAck().signIn!.authorizeUrl);
    expect(asked.origin).toBe("https://accounts.google.com");
    expect(asked.searchParams.get("client_id")).toBe("example-client");
    expect(asked.searchParams.get("scope")).toBe(WANTED.join(" "));
    expect(await finish(c, attemptId, { othersUseGoogle: false })).toEqual({ ok: true });
    expect(stored()).toBe("access-secret-1");
    expect((await c.tools(ID)).map((t) => t.name)).toContain("search_messages");
  });

  it("refuses to start without a saved Google project", async () => {
    await start(await wolfd(), { client: null });
    expect(lastAck()).toMatchObject({ ok: false, reason: "address_refused", message: "No Google project is saved on the hub" });
    expect(attempts).toEqual([]);
  });

  it("refuses a second Google connection", async () => {
    const c = await wolfd();
    await signIn(c);
    await start(c, { id: "cn-other", url: googleUrl("read", "off") });
    expect(lastAck()).toMatchObject({ ok: false, reason: "address_refused" });
    expect(attempts).toHaveLength(1);
  });

  it("forgets the client once the attempt has expired", async () => {
    const c = await wolfd();
    await start(c);
    expect(attempts[0]!.session.client.secret).toBe(SECRET);
    clock += 11 * 60_000;
    await c.sync();
    expect(attempts[0]!.session.client.secret).toBeUndefined();
  });

  it.each([
    ["no", undefined],
    ["a shorter", WANTED.slice(0, 2)],
    ["a longer", [...WANTED, scope("gmail.send")]],
  ])("stores nothing for %s list of permissions, and names both lists", async (_, granted) => {
    google.granted = granted?.join(" ");
    expect(await signIn(await wolfd())).toMatchObject({
      ok: false,
      reason: "wrong_permissions",
      permissions: { requested: WANTED, ...(granted ? { granted } : {}) },
    });
    expect("granted" in (lastAck() as unknown as { permissions: object }).permissions).toBe(granted !== undefined);
    expect([existsSync(file(`${ID}.json`)), existsSync(file(`tokens/${ID}.json`))]).toEqual([false, false]);
  });

  it("cuts a long list of permissions to what the hub takes", async () => {
    google.granted = [...Array.from({ length: 60 }, (_, i) => `extra-${i}`), "x".repeat(300)].reverse().join(" ");
    const ack = (await signIn(await wolfd())) as unknown as { permissions: { granted: string[] }; message: string };
    expect(ack.permissions.granted).toHaveLength(50);
    expect(ack.permissions.granted[0]).toBe("x".repeat(200));
    expect(ack.message.length).toBeLessThanOrEqual(400);
  });

  const refusedSignIn = async (extra: { othersUseGoogle?: boolean }, before?: () => void) => {
    google.granted = WANTED[0]!;
    const c = await wolfd();
    before?.();
    expect(await signIn(c, extra)).toMatchObject({ reason: "wrong_permissions" });
    return google.revoked.length;
  };
  const older = (issuer?: string) => () =>
    storedSignIn(den, "cn-old", { url: "https://service.example/mcp", origin: google.origin, accessToken: "an-older-token", ...(issuer && { issuer }) });

  it("ends a refused sign-in's access when this wolf is alone with a fresh one", async () => {
    expect(await refusedSignIn({ othersUseGoogle: false })).toBe(2);
  });

  it.each<[string, { othersUseGoogle?: boolean }, (() => void) | undefined]>([
    ["another wolf uses Google", { othersUseGoogle: true }, undefined],
    ["the hub did not say", {}, undefined],
    ["an older Google token is stored", { othersUseGoogle: false }, older()],
    [
      "a stored token cannot be read",
      { othersUseGoogle: false },
      () => {
        mkdirSync(file("tokens"), { recursive: true, mode: 0o700 });
        writeFileSync(file("tokens/cn-old.json"), "{", { mode: 0o600 });
      },
    ],
    [
      "a stored record cannot be read",
      { othersUseGoogle: false },
      () => {
        writeFileSync(file("marks.json"), "{}", { mode: 0o600 });
        writeFileSync(file("cn-old.json"), "{", { mode: 0o600 });
      },
    ],
  ])("leaves a refused sign-in's access alone when %s", async (_, extra, before) => {
    expect(await refusedSignIn(extra, before)).toBe(0);
  });

  it("does not count a sign-in to another service as an older Google one", async () => {
    expect(await refusedSignIn({ othersUseGoogle: false }, older("https://service.example"))).toBe(2);
  });

  it("keeps an older working sign-in after a refused one", async () => {
    const c = await wolfd();
    await signIn(c);
    google.granted = WANTED[0]!;
    expect(await signIn(c)).toMatchObject({ reason: "wrong_permissions" });
    expect(google.revoked).toEqual([]);
    expect(stored()).toBe("access-secret-1");
    expect((await c.tools(ID, { fresh: true })).length).toBeGreaterThan(0);
  });

  it.each([
    [false, 2],
    [true, 0],
  ])("ends access after a failed save only when no other wolf uses Google (%s)", async (othersUseGoogle, revoked) => {
    const c = await wolfd();
    const attemptId = await start(c);
    mkdirSync(`${file("marks.json")}.tmp`, { recursive: true });
    expect(await finish(c, attemptId, { othersUseGoogle })).toMatchObject({ reason: "store_failed" });
    expect(google.revoked).toHaveLength(revoked);
    expect(existsSync(file(`tokens/${ID}.json`))).toBe(false);
  });

  it.each(["sign_out", "disconnect"] as const)("ends access on a %s only when the hub says to", async (kind) => {
    for (const [revoke, count] of [
      [true, 2],
      [false, 0],
      [undefined, 0],
    ] as const) {
      const c = await wolfd();
      const id = revoke === true ? ID : `cn-${String(revoke)}`;
      storedSignIn(den, id, { url: googleUrl(), origin: google.origin, accessToken: "stored-google-token" });
      await c.stop();
      const again = await wolfd();
      google.revoked.length = 0;
      hub.changes.push({ kind, connectionId: id, changeId: `ch-remove-${++nth}`, ...(revoke === undefined ? {} : { revoke }) });
      await again.sync();
      expect(lastAck()).toEqual({ ok: true });
      expect(google.revoked).toHaveLength(count);
      expect([existsSync(file(`${id}.json`)), existsSync(file(`tokens/${id}.json`))]).toEqual([false, false]);
    }
  });

  it("still ends another service's sign-in on a disconnect", async () => {
    older("https://service.example")();
    const c = await wolfd();
    hub.changes.push({ kind: "disconnect", connectionId: "cn-old", changeId: "ch-d" });
    await c.sync();
    expect(google.revoked).toHaveLength(2);
  });

  it("refuses a key for a Google address", async () => {
    const c = await wolfd();
    hub.changes.push({ kind: "key", ...target("ch-key"), keyHeader: "Authorization", sealed: "v1.junk" });
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "address_refused" });
  });

  it("signs out after a sign-in of its own, keeping the access when not told to end it", async () => {
    const c = await wolfd();
    await signIn(c);
    expect(await remove(c, "sign_out", false)).toEqual({ ok: true });
    expect(google.revoked).toEqual([]);
    expect(existsSync(file(`tokens/${ID}.json`))).toBe(false);
  });
});

describe("a Google sign-in being renewed", () => {
  const tokenFile = () => file(`tokens/${ID}.json`);
  const entry = () => JSON.parse(readFileSync(tokenFile(), "utf8"));
  const age = (leftMs: number, change: (tokens: { scopes?: string[] }) => void = () => {}) => {
    const held = entry();
    held.tokens.expiresAtMs = Date.now() + leftMs;
    held.savedAtMs = Date.now() - 3_600_000;
    change(held.tokens);
    writeFileSync(tokenFile(), JSON.stringify(held), { mode: 0o600 });
  };
  const list = (c: Connections) => c.tools(ID, { fresh: true });

  async function renewing(answer: string[] | undefined, leftMs = -1000) {
    const api = fakeGoogleApi();
    const c = await wolfd(api.requester);
    await signIn(c);
    google.granted = answer?.join(" ");
    age(leftMs);
    return { c, api };
  }

  async function expectStopped(c: Connections, api: ReturnType<typeof fakeGoogleApi>) {
    expect(entry()).toMatchObject({ needsSignIn: true });
    expect(hub.statuses.at(-1)).toMatchObject({ state: "needs_sign_in" });
    expect(await c.call(ID, "list_events", {}, { rule: undefined, blocked: [] })).toMatchObject({ status: "not_sent", error: { kind: "needs_sign_in" } });
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    expect(google.issued).toBe(2);
    expect(google.revoked).toEqual([]);
    expect(api.requests).toEqual([]);
  }

  it.each([
    ["a shorter", WANTED.slice(0, 2)],
    ["a longer", [...WANTED, scope("gmail.send")]],
    ["a different", [...WANTED.slice(0, 2), scope("gmail.send")]],
  ])("stops the sign-in when the renewal names %s list of permissions", async (_, answer) => {
    const { c, api } = await renewing(answer);
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    expect(entry().tokens.scopes).toEqual(WANTED);
    await expectStopped(c, api);
  });

  it("stops the sign-in when the approved list is missing", async () => {
    const { c, api } = await renewing(WANTED);
    age(-1000, (tokens) => delete tokens.scopes);
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    expect(entry().tokens.scopes).toBeUndefined();
    await expectStopped(c, api);
  });

  it.each([
    ["the same list in another order", [...WANTED].reverse()],
    ["no list", undefined],
  ])("carries on when the renewal names %s", async (_, answer) => {
    const { c } = await renewing(answer);
    expect((await list(c)).length).toBeGreaterThan(0);
    expect(stored()).toBe("access-secret-2");
    expect(entry().needsSignIn).toBeUndefined();
  });

  it("gives the renewed token to none of the calls sharing the renewal", async () => {
    const { c, api } = await renewing(WANTED.slice(0, 2));
    const kind = { status: "rejected", reason: { kind: "needs_sign_in" } };
    expect(await Promise.allSettled([list(c), list(c)])).toMatchObject([kind, kind]);
    await expectStopped(c, api);
  });

  it("does not fall back to the old token after an early renewal", async () => {
    const { c, api } = await renewing(WANTED.slice(0, 2), 30_000);
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    await expectStopped(c, api);
  });

  it("lets no renewed token be used when the mark cannot be saved, until a new sign-in", async () => {
    const { c, api } = await renewing(WANTED.slice(0, 2), 30_000);
    const ignore = join(den, ".stignore");
    const kept = readFileSync(ignore);
    onResolve = () => rmSync(ignore, { force: true });
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    onResolve = undefined;
    expect(entry().needsSignIn).toBeUndefined();
    google.granted = undefined;
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    expect(google.issued).toBe(2);

    writeFileSync(ignore, kept);
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    await expectStopped(c, api);
    await expect(list(await wolfd(api.requester))).rejects.toMatchObject({ kind: "needs_sign_in" });
    expect(google.issued).toBe(2);

    google.granted = WANTED.join(" ");
    expect(await signIn(c)).toEqual({ ok: true });
    expect((await list(c)).length).toBeGreaterThan(0);
  });

  it("works again after a new correct sign-in", async () => {
    const { c } = await renewing(WANTED.slice(0, 2));
    await expect(list(c)).rejects.toMatchObject({ kind: "needs_sign_in" });
    google.granted = WANTED.join(" ");
    expect(await signIn(c)).toEqual({ ok: true });
    expect((await list(c)).length).toBeGreaterThan(0);
    expect(entry().needsSignIn).toBeUndefined();
    expect(hub.statuses.at(-1)).toEqual({ state: "connected" });
  });

  it("leaves another service's sign-in as it was when its list changes", async () => {
    storedSignIn(den, ID, { url: googleUrl(), origin: google.origin, accessToken: "an-older-token", issuer: "https://service.example" });
    age(-1000, (tokens) => (tokens.scopes = WANTED));
    google.granted = WANTED[0]!;
    const c = await wolfd();
    expect((await list(c)).length).toBeGreaterThan(0);
    expect(entry().tokens.scopes).toEqual([WANTED[0]]);
  });
});

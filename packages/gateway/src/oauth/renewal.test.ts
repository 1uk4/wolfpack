import { afterEach, describe, expect, it } from "vitest";
import { fakeNetwork } from "../__fixtures__/connect.js";
import { fakeAuth } from "../__fixtures__/fake-auth.js";
import type { StoredSignIn, TokenStore } from "../stores.js";
import { tokenKeeperOn } from "./renewal.js";
import type { TokenSet } from "./types.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

function memoryStore() {
  const signIns = new Map<string, string>();
  let tail: Promise<unknown> = Promise.resolve();
  const state = { writesLeft: Infinity, locks: 0 };
  const read = async (id: string) => {
    const text = signIns.get(id);
    return text === undefined ? undefined : (JSON.parse(text) as StoredSignIn);
  };
  const store: TokenStore = {
    read,
    locked(id, run) {
      state.locks++;
      const next = tail.then(() =>
        run({
          read: () => read(id),
          write: async (signIn) => {
            if (state.writesLeft-- <= 0) throw new Error("disk full");
            signIns.set(id, JSON.stringify(signIn));
          },
          delete: async () => void signIns.delete(id),
        }),
      );
      tail = next.catch(() => {});
      return next;
    },
  };
  return { store, state, read };
}

type Answer = [number, Record<string, unknown>] | "drop";

async function setup(tokens: Partial<TokenSet> = {}) {
  const answers: Answer[] = [];
  let gate: Promise<void> = Promise.resolve();
  let issued = 1;
  const f = await fakeAuth({
    token: (_, res) =>
      void gate.then(() => {
        const n = ++issued;
        const answer = answers.shift() ?? [200, { token_type: "Bearer", access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 }];
        if (answer === "drop") return void res.socket?.destroy();
        res.writeHead(answer[0]).end(JSON.stringify(answer[1]));
      }),
  });
  close = f.close;
  const memory = memoryStore();
  const keeper = tokenKeeperOn(fakeNetwork(), memory.store);
  const session = { issuer: f.origin, tokenEndpoint: `${f.origin}/token`, client: { id: "c", authMethod: "none" as const }, approvedPrivateOrigin: f.origin };
  const first = { accessToken: "access-1", refreshToken: "refresh-1", expiresAtMs: Date.now() - 1000, scopes: ["read"], ...tokens };
  await keeper.keep("cn-a", session, first);
  memory.state.locks = 0;
  const hold = () => {
    let release = () => {};
    gate = new Promise((done) => (release = done));
    return release;
  };
  const sent = () => f.asked("/token").map((s) => new URLSearchParams(s.body).get("refresh_token"));
  return { keeper, session, answers, hold, sent, ...memory, stored: () => memory.read("cn-a") };
}

const get = (s: Awaited<ReturnType<typeof setup>>, rejected?: string) => s.keeper.accessToken("cn-a", { rejected });
const kind = (p: Promise<unknown>) =>
  p.then(
    (value) => `returned ${String(value)}`,
    (e: { kind?: string }) => e.kind,
  );
const arrived = async (s: Awaited<ReturnType<typeof setup>>) => {
  while (s.sent().length === 0) await new Promise((done) => setTimeout(done, 5));
};

describe("a kept sign-in", () => {
  it("is renewed once for several callers, and saved before the token is handed out", async () => {
    const s = await setup();
    expect(await Promise.all([get(s), get(s), get(s)])).toEqual(["access-2", "access-2", "access-2"]);
    expect(s.sent()).toEqual(["refresh-1"]);
    expect((await s.stored())?.tokens).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2", scopes: ["read"] });
  });

  it.each([
    ["not renewed while fresh", 3600_000, "access-1"],
    ["renewed when about to expire", 30_000, "access-2"],
  ])("is %s", async (_, left, expected) => {
    const s = await setup({ expiresAtMs: Date.now() + left });
    await s.store.locked("cn-a", async (entry) => entry.write({ ...(await entry.read())!, savedAtMs: Date.now() - 3600_000 }));
    expect(await get(s)).toBe(expected);
  });

  it("does not renew a short-lived token that was just issued", async () => {
    const s = await setup({ expiresAtMs: Date.now() + 30_000 });
    expect(await get(s)).toBe("access-1");
    expect([s.sent(), s.state.locks]).toEqual([[], 0]);
  });

  it("uses a token with no expiry until the service rejects it, and renews once per rejected token", async () => {
    const s = await setup({ expiresAtMs: undefined });
    expect(await get(s)).toBe("access-1");
    expect(await get(s, "access-1")).toBe("access-2");
    expect(await get(s, "access-1")).toBe("access-2");
    expect(s.sent()).toEqual(["refresh-1"]);
  });

  it("keeps the old refresh token and scopes when the answer names none", async () => {
    const s = await setup();
    s.answers.push([200, { token_type: "Bearer", access_token: "next" }]);
    expect(await get(s)).toBe("next");
    expect((await s.stored())?.tokens).toEqual({ accessToken: "next", refreshToken: "refresh-1", scopes: ["read"] });
  });

  it("is marked dead once the server refuses it, and the server is not asked again", async () => {
    const s = await setup();
    s.answers.push([400, { error: "invalid_grant" }]);
    expect(await kind(get(s))).toBe("needs_sign_in");
    expect(await kind(get(s))).toBe("needs_sign_in");
    expect(s.sent()).toHaveLength(1);
    expect((await s.stored())?.needsSignIn).toBe(true);
  });

  it.each<[string, Answer]>([
    ["unreachable", "drop"],
    ["server_error", [503, {}]],
    ["server_error", [400, { error: "invalid_client" }]],
  ])("keeps its state after %s", async (failure, answer) => {
    const s = await setup();
    s.answers.push(answer);
    expect(await kind(get(s))).toBe(failure);
    expect(await get(s)).toBe("access-3");
  });

  it("gives the still valid token when an early renewal fails, but not one the service rejected", async () => {
    const s = await setup({ expiresAtMs: Date.now() + 30_000 });
    await s.store.locked("cn-a", async (entry) => entry.write({ ...(await entry.read())!, savedAtMs: Date.now() - 3600_000 }));
    s.answers.push("drop", "drop");
    expect(await get(s)).toBe("access-1");
    expect(await kind(get(s, "access-1"))).toBe("unreachable");
  });

  it("gives the still valid token when the store fails, but not one the service rejected", async () => {
    const s = await setup({ expiresAtMs: Date.now() + 30_000 });
    await s.store.locked("cn-a", async (entry) => entry.write({ ...(await entry.read())!, savedAtMs: Date.now() - 3600_000 }));
    s.store.locked = async () => Promise.reject(new Error("locked by another process"));
    expect(await get(s)).toBe("access-1");
    await expect(get(s, "access-1")).rejects.toThrow("locked by another process");
  });

  it("gives a caller whose token was rejected a newer one, also when it joins a renewal that failed", async () => {
    const s = await setup({ expiresAtMs: Date.now() + 30_000 });
    await s.store.locked("cn-a", async (entry) => entry.write({ ...(await entry.read())!, savedAtMs: Date.now() - 3600_000 }));
    s.answers.push([503, {}]);
    const release = s.hold();
    const early = get(s);
    await arrived(s);
    const rejected = get(s, "access-1");
    release();
    expect(await Promise.all([early, rejected])).toEqual(["access-1", "access-3"]);
  });

  it("needs a new sign-in when it has expired and cannot be renewed", async () => {
    const s = await setup({ refreshToken: undefined });
    expect(await kind(get(s))).toBe("needs_sign_in");
    expect(s.sent()).toEqual([]);
  });

  it("hands out nothing when the renewed tokens cannot be saved", async () => {
    const s = await setup();
    s.state.writesLeft = 1;
    const error = await get(s).then(
      () => expect.unreachable("a token was handed out"),
      (e: Error) => e,
    );
    expect(error.message).toBe("the renewed sign-in could not be saved");
  });

  it("does not spend its refresh token when the store cannot save", async () => {
    const s = await setup();
    s.state.writesLeft = 0;
    await expect(get(s)).rejects.toThrow("disk full");
    expect(s.sent()).toEqual([]);
  });

  it("is tried once more, not once each, for callers whose joined renewal failed", async () => {
    const s = await setup();
    s.answers.push([503, {}], [503, {}], [503, {}], [503, {}]);
    const release = s.hold();
    const callers = [get(s), get(s, "access-0"), get(s, "access-0"), get(s, "access-0")].map(kind);
    await arrived(s);
    release();
    expect(await Promise.all(callers)).toEqual(Array(4).fill("server_error"));
    expect(s.sent()).toHaveLength(2);
  });

  it("is renewed for the others when one caller gives up", async () => {
    const s = await setup();
    const release = s.hold();
    const caller = new AbortController();
    const gone = kind(s.keeper.accessToken("cn-a", { signal: caller.signal }));
    const staying = get(s);
    await arrived(s);
    caller.abort();
    expect(await gone).toBe("aborted");
    release();
    expect(await staying).toBe("access-2");
  });

  it("does not come back when deleted during a renewal", async () => {
    const s = await setup();
    const release = s.hold();
    const renewing = get(s);
    await arrived(s);
    const forgotten = s.keeper.forget("cn-a");
    release();
    await renewing;
    expect((await forgotten)?.tokens.refreshToken).toBe("refresh-2");
    expect(await s.stored()).toBeUndefined();
    expect(await kind(get(s))).toBe("needs_sign_in");
  });

  it("is not overwritten by a late renewal once replaced by a new sign-in", async () => {
    const s = await setup();
    const release = s.hold();
    const renewing = get(s);
    await arrived(s);
    const replaced = s.keeper.keep("cn-a", s.session, { accessToken: "new-sign-in", refreshToken: "new-refresh" });
    release();
    await Promise.all([renewing, replaced]);
    expect(await get(s)).toBe("new-sign-in");
  });

  it("stops only once a renewal that was sent, and a sign-in being saved, are saved", async () => {
    const s = await setup();
    const release = s.hold();
    const renewing = get(s);
    await arrived(s);
    const saved = s.keeper.keep("cn-a", s.session, { accessToken: "new-sign-in", refreshToken: "new-refresh" });
    let stopped = false;
    const stopping = s.keeper.stop().then(() => (stopped = true));
    await new Promise((done) => setTimeout(done, 50));
    expect([stopped, s.keeper.renewing()]).toEqual([false, true]);
    release();
    await stopping;
    expect((await s.stored())?.tokens.accessToken).toBe("new-sign-in");
    expect(s.keeper.renewing()).toBe(false);
    await Promise.all([renewing, saved]);
  });

  it("sends nothing once stopping, also for a renewal still waiting for the store", async () => {
    const s = await setup();
    let free = () => {};
    const held = s.store.locked("cn-a", () => new Promise<void>((done) => (free = done)));
    const waiting = kind(get(s));
    while (s.state.locks < 2) await new Promise((done) => setTimeout(done, 5));
    await s.keeper.stop();
    free();
    await held;
    expect([await waiting, await kind(get(s)), s.sent()]).toEqual(["aborted", "aborted", []]);
  });
});

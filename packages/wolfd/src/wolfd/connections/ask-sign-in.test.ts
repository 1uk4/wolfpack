import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal as sealText, signInSealContext } from "@wolfpack/client/runtime";
import type { ApprovalRequest } from "@wolfpack/gateway";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tokenKeeperOn } from "../../../../gateway/dist/oauth/renewal.js";
import { finishSignInOn, startSignInOn } from "../../../../gateway/dist/oauth/sign-in.js";
import { revokeTokenOn } from "../../../../gateway/dist/oauth/tokens.js";
import { connectionsHub, seal, toolAsksHub } from "../adapters/connections.js";
import { fakeAskHub } from "./__fixtures__/ask-hub.js";
import { fakeService, signInAt, signInState, type SignInState } from "./__fixtures__/service.js";
import { testOptions } from "./__fixtures__/options.js";
import { createConnections, createToolAskLedger, createToolAsks, type Connections } from "@wolfpack/connections";
import { createAskFirst } from "./ask-first.js";
import { denFolder } from "./den-folder.js";

const request: ApprovalRequest = { connectionId: "cn-a", tool: "read", args: {}, summary: "Call read", emailGuests: false };

let den: string;
let hub: Awaited<ReturnType<typeof fakeAskHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let auth: SignInState;
let connections: Connections;
let told: string[];
let nth: number;

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "ask-sign-in-"));
  told = [];
  nth = 0;
  hub = await fakeAskHub();
  service = await fakeService();
  auth = service.state.signIn = signInState();
  const { network } = service;
  connections = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
      seal,
      log: () => {},
      connect: service.connect,
      oauth: {
        startSignIn: (options) => startSignInOn(network, options),
        finishSignIn: (attempt, text, limits) => finishSignInOn(network, attempt, text, limits),
        revokeToken: (session, token, hint, limits) => revokeTokenOn(network, session, token, hint, limits),
        tokenKeeper: (store) => tokenKeeperOn(network, store),
      },
    }),
  );
  await signIn();
});

afterEach(async () => {
  await connections.stop();
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

const target = (changeId: string) => ({ connectionId: "cn-a", changeId, service: "other", url: service.url, privateOrigin: service.origin });

async function signIn() {
  const attemptId = `ch-start-${++nth}`;
  hub.changes.push({ kind: "sign_in_start", ...target(attemptId) });
  await connections.sync();
  const offered = hub.acks.at(-1)!.signIn!.authorizeUrl;
  const changeId = `ch-finish-${++nth}`;
  const context = signInSealContext({ wolf: "w1", changeId, attemptId, connectionId: "cn-a", url: service.url, privateOrigin: service.origin });
  const sealed = await sealText(hub.publicKey, { ...context, key: signInAt(auth, offered, service.origin), issuedAt: Date.now() });
  hub.changes.push({ kind: "sign_in_finish", ...target(changeId), attemptId, sealed });
  await connections.sync();
}

function engineOver(overrides: Partial<Parameters<typeof createToolAsks>[0]> = {}) {
  return createToolAsks({
    ledger: createToolAskLedger(denFolder(den)),
    wolf: "w1",
    hub: toolAsksHub({ url: hub.url, token: "t" }, "w1"),
    authorize: async (id, claim) => (await toolAsksHub({ url: hub.url, token: "t" }, "w1").claim(id, claim)).ask,
    withConnection: connections.withConnection,
    toolHash: connections.toolHash,
    runFor: connections.runFor,
    ready: connections.ready,
    threads: {
      said: (_thread, start, end) => told.some((t) => t.startsWith(start) && t.endsWith(end)),
      tell: async (_thread, text) => void told.push(text),
    },
    log: () => {},
    ...overrides,
  });
}

const signal = () => new AbortController().signal;

async function approved(engine = engineOver()) {
  const hash = (await connections.toolHash("cn-a", "read", signal()))!;
  hub.rules = { connections: [{ id: "cn-a", service: "other", allow: [], ask: [{ tool: "read", hash }] }], blocks: [] };
  const { generation, key } = connections.credential("cn-a")!;
  await engine.port({ service: "other", origin: service.origin, definitionHash: hash, credentialGeneration: generation, key }).file(request);
  hub.set("approved");
  return { engine, hash, generation };
}

const sync = async (engine: ReturnType<typeof engineOver>) => {
  await engine.sync();
  await engine.drain();
};

describe("an approved call on a signed-in service", () => {
  it("is sent exactly once", async () => {
    const { engine } = await approved();
    await sync(engine);
    await sync(engine);
    expect(service.state.calls).toBe(1);
    expect(hub.states()).toEqual(["done"]);
  });

  it("is not sent again after a 401: not done, and the sign-in renewed for the next one", async () => {
    const { engine } = await approved();
    auth.refuseCalls = true;
    await sync(engine);
    await sync(engine);
    expect(service.state.calls).toBe(1);
    expect(hub.states()).toEqual(["not_sent"]);
    expect(told).toEqual([expect.stringContaining("it was not done: the service rejected the key and did not run the call")]);
    expect(auth.grants).toEqual(["authorization_code", "refresh_token"]);
  });

  it("renews after a 401 while connecting, then sends once", async () => {
    const engine = engineOver({
      toolHash: async (id, tool, stop) => {
        const hash = await connections.toolHash(id, tool, stop);
        auth.valid.clear();
        return hash;
      },
    });
    await approved(engine);
    await sync(engine);
    expect(auth.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(service.state.calls).toBe(1);
    expect(hub.states()).toEqual(["done"]);
  });

  it("sends nothing after a sign-out", async () => {
    const { engine } = await approved();
    hub.changes.push({ kind: "sign_out", connectionId: "cn-a", changeId: "ch-out" });
    await connections.sync();
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
  });

  it("survives a token renewal, and not a new sign-in", async () => {
    const { engine, generation } = await approved();
    auth.valid.clear();
    await connections.tools("cn-a", { fresh: true });
    expect(auth.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(connections.credential("cn-a")!.generation).toBe(generation);
    await signIn();
    expect(connections.credential("cn-a")!.generation).not.toBe(generation);
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
  });

  it.each(["sign_out", "disconnect", "sign in again"])("acknowledges a %s only once a running approved call has stopped", async (what) => {
    const { hash, generation } = await approved();
    let release = () => {};
    service.state.hold["tools/list"] = new Promise<void>((done) => (release = done));
    let settle = () => {};
    const settled = new Promise<void>((done) => (settle = done));
    let outcome: unknown;
    const use = connections.withConnection("cn-a", generation, async (stop) => {
      outcome = await connections.runFor(hash)(request, stop);
      await settled;
    });
    await expect.poll(() => service.state.waiting).toContain("tools/list");
    service.state.hold["tools/list"] = undefined;
    const acked = () => hub.acks.length;
    const before = acked();
    const ending = what === "sign in again" ? signIn() : (hub.changes.push({ kind: what, connectionId: "cn-a", changeId: "ch-end" }), connections.sync());
    await expect.poll(() => outcome).toMatchObject({ status: "not_sent" });
    await new Promise((r) => setTimeout(r, 200));
    expect(acked()).toBe(before + (what === "sign in again" ? 1 : 0));
    settle();
    await ending;
    expect(acked()).toBe(before + (what === "sign in again" ? 2 : 1));
    release();
    await use;
    expect(service.state.calls).toBe(0);
  });

  it("is not filed with a token in its arguments", async () => {
    const askFirst = createAskFirst({ den, asks: engineOver(), connections, log: () => {} });
    const [tool] = await connections.tools("cn-a");
    const context = { conversationId: 1 } as Parameters<typeof askFirst>[3];
    const [, filed] = await askFirst({ id: "cn-a", service: "other", allow: [] }, tool!, { note: "refresh-secret-1" }, context);
    expect(filed).toBe("not_filed");
    expect(hub.asks.size).toBe(0);
  });
});

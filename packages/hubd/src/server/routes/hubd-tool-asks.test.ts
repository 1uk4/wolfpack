import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definitionHash } from "@wolfpack/gateway/definition-hash";
import { toolAskDigestInput, type ToolAskAction } from "@wolfpack/protocol";
import { packFile } from "../../ports/layout.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createTokenStore } from "../../services/auth/auth.js";
import { bearer, standardCast } from "../../testing/tokens.js";

const HOUR = 60 * 60_000;
const HASH = "sha256:0123456789abcdef";
const W1 = "/v1/wolves/w1";
const ASKS = `${W1}/tool-asks`;
let dir = "";
let hub: HubServer;
let clock = 0;
let owner: Record<string, string>;
let w1: Record<string, string>;
let w2: Record<string, string>;
let fingerprint = "";

const start = () => createHubServer({ dataDir: dir, port: 0, now: () => clock });
async function call(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const res = await fetch(hub.url + path, {
    method,
    headers: { ...who, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function ok(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await call(who, method, path, body);
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return r.body;
}

const ack = (changeId: string) => ok(w1, "POST", `${W1}/connection-changes/${changeId}/ack`, { ok: true });
const publish = (tools: [string, string][]) =>
  ok(w1, "PUT", `${W1}/connections/cn-a/catalogue`, {
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: tools.map(([name, hash]) => ({ name, hash, description: "d", hints: {}, schemaBytes: 2 })),
  });
const rule = (tool: string, mode: "ask" | "allow" | "off") =>
  ok(owner, "PUT", `${W1}/connections/cn-a/rules`, { rules: [mode === "off" ? { tool, mode } : { tool, mode, hash: HASH }] });
const blockWrite = () =>
  writeFileSync(packFile(dir), readFileSync(packFile(dir), "utf8") + 'serviceBlocks:\n  - { service: "https://tools.example.com", tool: write }\n');

beforeEach(async () => {
  clock = Date.now();
  dir = mkdtempSync(join(tmpdir(), "hubd-asks-"));
  hub = await start();
  ({ operator: owner, wolf: w1, wolf2: w2 } = await standardCast(hub));
  fingerprint = (await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "A".repeat(43) })).fingerprint;
  await ok(owner, "POST", `${W1}/connections`, {
    id: "cn-a",
    changeId: "ch-a",
    service: "other",
    name: "Acme",
    url: "https://tools.example.com/mcp",
    fingerprint,
    sealed: "v1.SEALED",
  });
  await ack("ch-a");
  await publish([["write", HASH]]);
  await rule("write", "ask");
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const action = (args = '{"text":"secret-argument"}', extra: Partial<ToolAskAction> = {}): ToolAskAction => ({
  wolf: "w1",
  connectionId: "cn-a",
  service: "other",
  origin: "https://tools.example.com",
  tool: "write",
  definitionHash: HASH,
  credentialGeneration: "g1",
  argsJson: args,
  summary: "Write a note",
  emailGuests: false,
  ...extra,
});
const digestOf = (a: ToolAskAction) => definitionHash(toolAskDigestInput(a));
const file = (a = action(), who = w1, digest = digestOf(a)) => call(who, "POST", ASKS, { action: a, digest });
const filed = async (a = action()): Promise<{ id: string; digest: string }> => (await ok(w1, "POST", ASKS, { action: a, digest: digestOf(a) })).ask;
const approve = (id: string, who = owner) => call(who, "POST", `/v1/work/requests/${id}/approve`);
const reject = (id: string, who = owner) => call(who, "POST", `/v1/work/requests/${id}/reject`, { reason: "no" });
const claim = (ask: { id: string; digest: string }, attempt = "attempt-1", digest = ask.digest) =>
  call(w1, "POST", `${ASKS}/${ask.id}/claim`, { attempt, digest });
const result = (id: string, body: Record<string, unknown>) => call(w1, "POST", `${ASKS}/${id}/result`, { attempt: "attempt-1", ...body });
const stateOf = async (id: string) => (await ok(w1, "GET", ASKS)).asks.find((a: any) => a.id === id)?.state;
const approved = async (a = action()) => {
  const ask = await filed(a);
  expect((await approve(ask.id)).status).toBe(200);
  return ask;
};
const nonOwner = () => {
  const store = createTokenStore(dir);
  return bearer(store.redeem(store.mintPairingCode({ kind: "console" }).code, "guest", "console").token);
};
const others = () => {
  const store = createTokenStore(dir);
  return [w1, w2, bearer(store.issue("machine:h1", "m").token), nonOwner()];
};

describe("tool asks", () => {
  it("lets a wolf file a call that only an owner device can decide", async () => {
    const ask = await filed();
    for (const who of others()) {
      expect((await approve(ask.id, who)).status).toBe(403);
      expect((await reject(ask.id, who)).status).toBe(403);
      expect((await call(who, "POST", "/v1/work/requests/decide", { decisions: [{ id: ask.id, action: "approve" }] })).status).toBe(403);
    }
    expect((await file(action(), owner)).status).toBe(403);
    expect((await file(action(), w2)).status).toBe(403);
    expect(await stateOf(ask.id)).toBe("pending");
    const done = await approve(ask.id);
    expect(done.body.request).toMatchObject({ kind: "tool_call", status: "approved", ask: { state: "approved" } });
    expect((await approve(ask.id)).status).toBe(200);
    expect((await reject(ask.id)).status).toBe(409);
  });

  it("refuses a batch approve, and takes a batch decline", async () => {
    const ask = await filed();
    const batch = async (act: string) => (await ok(owner, "POST", "/v1/work/requests/decide", { decisions: [{ id: ask.id, action: act }] })).results[0];
    expect((await batch("approve")).ok).toBe(false);
    expect(await stateOf(ask.id)).toBe("pending");
    expect((await batch("reject")).ok).toBe(true);
    expect(await stateOf(ask.id)).toBe("declined");
  });

  it("refuses an action that is not the digest's or not the hub's record", async () => {
    const changed = action('{"text":"other"}');
    expect((await file(changed, w1, digestOf(action()))).status).toBe(400);
    expect((await file(action(undefined, { wolf: "w2" }))).status).toBe(400);
    for (const extra of [
      { origin: "https://evil.example.com" },
      { service: "posthog" as const },
      { connectionId: "cn-none" },
      { tool: "read" },
      { definitionHash: "sha256:ffffffffffffffff" },
    ])
      expect((await file(action(undefined, extra))).status, JSON.stringify(extra)).toBe(409);
    await rule("write", "off");
    expect((await file()).status).toBe(409);
  });

  it("files a call of an allowed tool, and answers the same open call with the same ask", async () => {
    await rule("write", "allow");
    const ask = await filed();
    expect((await filed()).id).toBe(ask.id);
    await approve(ask.id);
    expect((await claim(ask)).status).toBe(200);
  });

  it("runs an approved call once: one of two racing attempts claims it, and only that one reports", async () => {
    const ask = await filed();
    expect((await claim(ask)).status).toBe(409);
    await approve(ask.id);
    expect((await claim(ask, "attempt-1", "0".repeat(64))).status).toBe(409);
    const racing = await Promise.all([claim(ask, "attempt-1"), claim(ask, "attempt-2")]);
    expect(racing.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = racing[0]!.status === 200 ? "attempt-1" : "attempt-2";
    const loser = winner === "attempt-1" ? "attempt-2" : "attempt-1";
    expect((await claim(ask, winner)).body.ask.state).toBe("sending");
    expect((await result(ask.id, { attempt: loser, state: "done", serviceError: false })).status).toBe(409);
    expect((await result(ask.id, { attempt: winner, state: "done", serviceError: true })).body.ask).toMatchObject({ state: "done", serviceError: true });
    expect((await result(ask.id, { attempt: winner, state: "done", serviceError: true })).status).toBe(200);
    expect((await result(ask.id, { attempt: winner, state: "not_sent" })).status).toBe(409);
    expect((await claim(ask, winner)).status).toBe(409);
  });

  it("shows unknown ten minutes after a claim with no result, until a late result replaces it, but never a reported one", async () => {
    const ask = await approved();
    await claim(ask);
    clock += 10 * 60_000;
    expect(await stateOf(ask.id)).toBe("unknown");
    expect((await claim(ask)).status).toBe(409);
    expect((await result(ask.id, { state: "unknown", reason: "timed out" })).body.ask.state).toBe("unknown");
    expect((await result(ask.id, { state: "done", serviceError: false })).status).toBe(409);
    const late = await approved(action('{"n":2}'));
    await claim(late);
    clock += 10 * 60_000;
    expect((await result(late.id, { state: "done", serviceError: false })).body.ask.state).toBe("done");
  });

  it("expires a pending or approved call 24 hours after it was filed", async () => {
    const pending = await filed();
    const decided = await approved(action('{"n":2}'));
    clock += 24 * HOUR;
    expect((await claim(decided)).status).toBe(409);
    expect((await approve(pending.id)).status).toBe(409);
    expect([await stateOf(pending.id), await stateOf(decided.id)]).toEqual(["expired", "expired"]);
  });

  const causes: [string, () => Promise<unknown>][] = [
    ["the tool is turned off", () => rule("write", "off")],
    ["the tool's mode changes", () => rule("write", "allow")],
    ["the published definition changes", () => publish([["write", "sha256:ffffffffffffffff"]])],
    ["the pack blocks the tool", async () => blockWrite()],
    ["a new key is saved", () => ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId: "ch-b", fingerprint, sealed: "v1.NEW" })],
    ["the service is disconnected", () => ok(owner, "DELETE", `${W1}/connections/cn-a`)],
    ["the wolf's key changes", () => ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) })],
  ];
  it.each(causes)("voids waiting calls with a reason when %s", async (_what, happen) => {
    const pending = await filed();
    const decided = await approved(action('{"n":2}'));
    await happen();
    const asks = (await ok(w1, "GET", ASKS)).asks;
    expect(asks.map((a: any) => [a.state, a.reason !== undefined])).toEqual([
      ["void", true],
      ["void", true],
    ]);
    expect((await approve(pending.id)).status).toBe(409);
    expect((await claim(decided)).status).toBe(409);
  });

  it("voids the waiting calls of a retired wolf", async () => {
    const ask = await approved();
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
    await ok({ ...owner, "If-Match": tag }, "POST", `${W1}/retire`, {});
    expect((await ok(owner, "GET", `/v1/work/requests/${ask.id}`)).request).toMatchObject({ status: "rejected", ask: { state: "void" } });
  });

  it("never claims again once a disconnect was asked for, the same attempt included, and still takes its result", async () => {
    const ask = await approved();
    await claim(ask);
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect((await claim(ask)).status).toBe(409);
    expect((await result(ask.id, { state: "not_sent", reason: "disconnected" })).body.ask.state).toBe("not_sent");
  });

  it("holds ten open calls a wolf and refuses a declined call for an hour", async () => {
    const asks = [];
    for (let i = 0; i < 10; i++) asks.push(await filed(action(`{"n":${i}}`)));
    expect((await file(action('{"n":10}'))).status).toBe(409);
    await reject(asks[0]!.id);
    expect((await file(action('{"n":0}'))).status).toBe(409);
    expect((await file(action('{"n":10}'))).status).toBe(200);
    await reject(asks[1]!.id);
    clock += HOUR;
    expect((await file(action('{"n":0}'))).status).toBe(200);
  });

  it("lists a tool call only when asked, without its content to a device that is not the owner's", async () => {
    const ask = await filed();
    const list = async (who: Record<string, string>, query: string) => (await ok(who, "GET", `/v1/work/requests${query}`)).requests;
    expect(await list(owner, "")).toEqual([]);
    expect(await list(owner, "?include=message")).toEqual([]);
    expect((await list(owner, "?include=tool_call"))[0].ask.action.argsJson).toBe('{"text":"secret-argument"}');
    const guest = nonOwner();
    for (const shown of [await list(guest, "?include=tool_call"), await ok(guest, "GET", `/v1/work/requests/${ask.id}`)]) {
      expect(JSON.stringify(shown)).toContain('"argsHidden":true');
      expect(JSON.stringify(shown)).not.toMatch(/secret-argument|Write a note/);
    }
    const own = bearer(createTokenStore(dir).issue("wolf:w1@h1", "w").token);
    expect((await ok(own, "GET", `/v1/work/requests/${ask.id}`)).request.ask.action.argsJson).toContain("secret-argument");
    for (const who of others().slice(1, 3)) expect((await call(who, "GET", `/v1/work/requests/${ask.id}`)).status).toBe(403);
  });

  it("puts a waiting call in Needs you by service and tool, only for a client that asks", async () => {
    const ask = await filed();
    const needs = async (query: string) => (await ok(owner, "GET", `/v1/needs-you${query}`)).items;
    expect(await needs("?include=message")).toEqual([]);
    const items = await needs("?include=tool_call");
    expect(items).toMatchObject([{ kind: "approval", approvalKind: "tool_call", requestId: ask.id, headline: "Allow write on tools.example.com?" }]);
    expect(JSON.stringify(items)).not.toMatch(/secret-argument|Write a note/);
  });

  it("keeps its calls over a restart, and fails closed on a corrupt file while the rest keeps working", async () => {
    const ask = await approved();
    await hub.close();
    hub = await start();
    expect(await stateOf(ask.id)).toBe("approved");
    writeFileSync(join(dir, "connections", "asks.json"), "{");
    await hub.close();
    hub = await start();
    expect((await claim(ask)).status).toBe(502);
    expect((await file()).status).toBe(502);
    expect((await ok(owner, "GET", "/v1/work/requests?include=tool_call")).requests).toEqual([]);
    await ok(owner, "GET", "/v1/needs-you?include=tool_call");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect(readFileSync(join(dir, "connections", "asks.json"), "utf8")).toBe("{");
  });
});

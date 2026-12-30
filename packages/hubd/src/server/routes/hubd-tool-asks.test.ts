import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const claim = (ask: { id: string; digest: string }, attempt = "attempt-1", digest = ask.digest, who = w1) =>
  call(who, "POST", `${ASKS}/${ask.id}/claim`, { attempt, digest });
const result = (id: string, body: Record<string, unknown>) => call(w1, "POST", `${ASKS}/${id}/result`, { attempt: "attempt-1", ...body });
const stateOf = async (id: string) => (await ok(w1, "GET", ASKS)).asks.find((a: any) => a.id === id)?.state;
const approved = async (a = action()) => {
  const ask = await filed(a);
  expect((await approve(ask.id)).status).toBe(200);
  return ask;
};
const listed = async (): Promise<any[]> => (await ok(w1, "GET", ASKS)).asks;
const connectionStatus = (state: "connected" | "key_failed") =>
  ok(w1, "PUT", `${W1}/connections/cn-a/status`, state === "connected" ? { state } : { state, reason: "rejected_key" });
const newKey = (changeId = "ch-b") => ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId, fingerprint, sealed: "v1.NEW" });
const etag = async () => ({ ...owner, "If-Match": (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")! });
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

  it("keeps a 20,000 character summary whole, and refuses one over any limit with the reason", async () => {
    const summary = `${"line of an invitation \u4e2d\u6587\n".repeat(800)}`.padEnd(20_000, "\u4e2d");
    const ask = await filed(action(undefined, { summary }));
    await hub.close();
    hub = await start();
    expect((await listed())[0].action.summary).toBe(summary);
    expect((await ok(owner, "GET", `/v1/work/requests/${ask.id}`)).request.ask.action.summary).toBe(summary);

    const over = await file(action('{"text":"b"}', { summary: `${summary}!` }));
    expect([over.status, over.body.error.message]).toEqual([400, expect.stringContaining("action.summary")]);
    const huge = await file(action('{"text":"c"}', { summary: "a".repeat(2 * 1024 * 1024) }));
    expect([huge.status, huge.body.error.message]).toEqual([400, expect.stringContaining("request body too large")]);
    expect(await listed()).toHaveLength(1);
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

  it("drops a retired wolf's calls, arguments and all, and refuses a late claim and report", async () => {
    const sent = await approved();
    await claim(sent);
    const waiting = await approved(action('{"n":"secret-argument-2"}'));
    await ok(await etag(), "POST", `${W1}/retire`, {});
    expect(readFileSync(join(dir, "connections", "asks.json"), "utf8")).not.toMatch(/secret-argument|Write a note/);
    for (const status of ["pending", "approved", "rejected"])
      expect((await ok(owner, "GET", `/v1/work/requests?status=${status}&include=tool_call`)).requests).toEqual([]);
    for (const old of [sent, waiting]) expect((await claim(old)).status).toBe(403);
    expect((await result(sent.id, { state: "done", serviceError: false })).status).toBe(403);
    expect((await call(owner, "GET", `/v1/work/requests/${sent.id}`)).status).toBe(404);
  });

  it("accepts only the digest of exactly this action", async () => {
    const DIGEST = "c156725414b0cc1fe456fbc5aaf1b2fbd317e4bf991710f94267f63552a77243";
    const fixed = action('{"n":1}', { precondition: { eventId: "ev1", etag: "e1" }, emailGuests: true });
    const tampered: Partial<ToolAskAction>[] = [
      { connectionId: "cn-b" },
      { service: "posthog" },
      { origin: "https://other.example.com" },
      { tool: "read" },
      { definitionHash: "sha256:ffffffffffffffff" },
      { credentialGeneration: "g2" },
      { argsJson: '{"n":2}' },
      { summary: "Write two notes" },
      { precondition: { eventId: "ev2", etag: "e1" } },
      { precondition: { eventId: "ev1", etag: "e2" } },
      { precondition: undefined },
      { emailGuests: false },
    ];
    for (const change of tampered) {
      const refused = await file({ ...fixed, ...change }, w1, DIGEST);
      expect([refused.status, refused.body.error.message], JSON.stringify(change)).toEqual([400, "the digest is not the action's"]);
    }
    expect((await file({ ...fixed, wolf: "w2" }, w1, DIGEST)).status).toBe(400);
    expect((await file(fixed, w1, DIGEST)).status).toBe(200);
  });

  it.each(causes)("refuses a claim made straight after %s", async (_what, happen) => {
    const decided = await approved();
    await happen();
    expect((await claim(decided)).status).toBe(409);
  });

  it.each(causes)("refuses an approve made straight after %s", async (_what, happen) => {
    const pending = await filed();
    await happen();
    expect((await approve(pending.id)).status).toBe(409);
  });

  it("holds a call, unrunnable but open, while the connection's key does not work", async () => {
    const pending = await filed();
    const decided = await approved(action('{"n":2}'));
    await connectionStatus("key_failed");
    for (const refused of [await approve(pending.id), await claim(decided)]) {
      expect([refused.status, refused.body.error.message]).toEqual([409, "that service is not connected"]);
    }
    expect((await listed()).map((a) => a.state)).toEqual(["pending", "approved"]);
    await connectionStatus("connected");
    expect((await approve(pending.id)).status).toBe(200);
    expect((await claim(decided)).status).toBe(200);
  });

  it("takes no call while a new key waits for the wolf, and takes it again once the wolf answered", async () => {
    await newKey();
    expect((await file()).status).toBe(409);
    await ok(w1, "POST", `${W1}/connection-changes/ch-b/ack`, { ok: false, reason: "bad_seal" });
    const ask = await approved();
    expect((await claim(ask)).status).toBe(200);
  });

  it("does not repeat a claim after the key was replaced, and still takes its result", async () => {
    const ask = await approved();
    await claim(ask);
    await newKey();
    await ack("ch-b");
    expect((await claim(ask)).status).toBe(409);
    expect((await result(ask.id, { state: "not_sent", reason: "new key" })).body.ask.state).toBe("not_sent");
  });

  it("gives one wolf nothing of another's call", async () => {
    const ask = await approved();
    const theirs = "/v1/wolves/w2/tool-asks";
    expect((await ok(w2, "GET", theirs)).asks).toEqual([]);
    expect((await call(w2, "POST", `${theirs}/${ask.id}/claim`, { attempt: "attempt-1", digest: ask.digest })).status).toBe(404);
    expect((await claim(ask, "attempt-1", ask.digest, w2)).status).toBe(403);
    await claim(ask);
    expect((await call(w2, "POST", `${theirs}/${ask.id}/result`, { attempt: "attempt-1", state: "done", serviceError: false })).status).toBe(404);
    expect((await call(w2, "POST", `${ASKS}/${ask.id}/result`, { attempt: "attempt-1", state: "done", serviceError: false })).status).toBe(403);
    expect((await call(w2, "GET", ASKS)).status).toBe(403);
    expect(await stateOf(ask.id)).toBe("sending");
  });

  it("counts pending, approved and sending calls against a wolf's ten, and no other wolf's", async () => {
    const asks = [];
    for (let i = 0; i < 10; i++) asks.push(await filed(action(`{"n":${i}}`)));
    for (const [i, ask] of asks.slice(0, 6).entries()) {
      await approve(ask.id);
      if (i < 3) await claim(ask);
    }
    expect((await file(action('{"n":10}'))).status).toBe(409);
    const W2 = "/v1/wolves/w2";
    const key = (await ok(w2, "PUT", `${W2}/connection-key`, { publicKey: "C".repeat(43) })).fingerprint;
    const made = { id: "cn-a", changeId: "ch-w2", service: "other", name: "Acme", url: "https://tools.example.com/mcp", fingerprint: key, sealed: "v1.SEALED" };
    await ok(owner, "POST", `${W2}/connections`, made);
    await ok(w2, "POST", `${W2}/connection-changes/ch-w2/ack`, { ok: true });
    const tool = { name: "write", hash: HASH, description: "d", hints: {}, schemaBytes: 2 };
    await ok(w2, "PUT", `${W2}/connections/cn-a/catalogue`, { capturedAt: "2026-01-01T00:00:00.000Z", tools: [tool] });
    await ok(owner, "PUT", `${W2}/connections/cn-a/rules`, { rules: [{ tool: "write", mode: "ask", hash: HASH }] });
    const other = action(undefined, { wolf: "w2" });
    await ok(w2, "POST", `${W2}/tool-asks`, { action: other, digest: digestOf(other) });
  });

  it("lists a finished call for 72 hours, and one the hub gave up on until the wolf reports", async () => {
    const declined = await filed();
    await reject(declined.id);
    const lost = await approved(action('{"n":2}'));
    await claim(lost);
    clock += 10 * 60_000;
    expect(await stateOf(lost.id)).toBe("unknown");
    clock += 72 * HOUR - 10 * 60_000;
    expect(await stateOf(declined.id)).toBe("declined");
    clock += 1;
    expect(await stateOf(declined.id)).toBeUndefined();
    clock += 100 * HOUR;
    expect(await stateOf(lost.id)).toBe("unknown");
    await result(lost.id, { state: "done", serviceError: false });
    clock += 72 * HOUR + 1;
    expect(await listed()).toEqual([]);
  });

  it("keeps a wolf's last 100 finished calls, a decline of the past hour and one it gave up on besides", { timeout: 60_000 }, async () => {
    const lost = await approved(action('{"lost":true}'));
    await claim(lost);
    clock += 10 * 60_000;
    const turnedDown = async (n: number) => {
      const ask = await filed(action(`{"n":${n}}`));
      await reject(ask.id);
      return ask.id;
    };
    const first = await turnedDown(0);
    for (let i = 1; i <= 100; i++) {
      clock += 1;
      await turnedDown(i);
    }
    expect((await file(action('{"n":0}'))).status).toBe(409);
    clock += HOUR;
    await turnedDown(101);
    expect((await call(owner, "GET", `/v1/work/requests/${first}`)).status).toBe(404);
    expect(await stateOf(lost.id)).toBe("unknown");
  });

  it("keeps the owner's reason from a device that is not the owner's", async () => {
    const ask = await filed();
    await reject(ask.id);
    expect((await ok(owner, "GET", `/v1/work/requests/${ask.id}`)).request).toMatchObject({ reason: "no", ask: { reason: "no" } });
    const shown = (await ok(nonOwner(), "GET", `/v1/work/requests/${ask.id}`)).request;
    expect([shown.reason, shown.ask.reason]).toEqual([undefined, undefined]);
  });

  it("gives a device that is not the owner's neither the digest nor the attempt", async () => {
    const ask = await approved();
    await claim(ask);
    const shown = (await ok(nonOwner(), "GET", `/v1/work/requests/${ask.id}`)).request.ask;
    expect([shown.state, shown.digest, shown.attempt]).toEqual(["sending", undefined, undefined]);
  });

  it("approves and claims nothing while pack.yaml cannot be read", async () => {
    const pending = await filed();
    const decided = await approved(action('{"n":2}'));
    const pack = readFileSync(packFile(dir), "utf8");
    writeFileSync(packFile(dir), "{");
    expect((await approve(pending.id)).status).toBe(502);
    expect((await claim(decided)).status).toBe(502);
    writeFileSync(packFile(dir), pack);
    expect((await listed()).map((a) => a.state)).toEqual(["pending", "approved"]);
  });

  it("leaves tool calls out of one work item's requests", async () => {
    await filed();
    expect((await ok(owner, "GET", "/v1/work/requests?include=tool_call&workId=work-default-abc1234")).requests).toEqual([]);
  });

  it("answers a worker token the same for a missing call as for another's, and changes nothing", async () => {
    const ask = await filed();
    clock += 24 * HOUR;
    for (const who of others().slice(1, 3))
      for (const id of [ask.id, "ask-missing"]) expect((await call(who, "GET", `/v1/work/requests/${id}`)).status, id).toBe(403);
    const own = bearer(createTokenStore(dir).issue("wolf:w1@h1", "w").token);
    expect((await call(own, "GET", "/v1/work/requests/ask-missing")).status).toBe(403);
    clock -= 24 * HOUR;
    expect(await stateOf(ask.id)).toBe("pending");
  });

  it("voids waiting calls as soon as a pack block is saved", async () => {
    const ask = await filed();
    const block = [{ service: "https://tools.example.com", tool: "write" }];
    await ok(await etag(), "PATCH", "/v1/pack", { patch: { serviceBlocks: block } });
    await ok(await etag(), "PATCH", "/v1/pack", { patch: { serviceBlocks: null } });
    expect(await stateOf(ask.id)).toBe("void");
  });

  it("shows a wolf re-created under a retired wolf's name none of the old calls", async () => {
    const ask = await approved();
    await claim(ask);
    const waiting = await filed(action('{"n":2}'));
    await ok(await etag(), "POST", `${W1}/retire`, {});
    await ok(await etag(), "DELETE", W1);
    await ok(await etag(), "POST", "/v1/wolves", { name: "w1", machine: "h1" });
    expect(await listed()).toEqual([]);
    for (const old of [ask, waiting]) expect((await claim(old)).status).toBe(404);
    expect((await result(ask.id, { state: "done", serviceError: false })).status).toBe(404);
    const own = bearer(createTokenStore(dir).issue("wolf:w1@h1", "w").token);
    expect((await call(own, "GET", `/v1/work/requests/${ask.id}`)).status).toBe(403);
    expect((await call(owner, "GET", `/v1/work/requests/${waiting.id}`)).status).toBe(404);
  });

  it("removes the calls an earlier hub kept for a retired wolf, leaving the live ones", async () => {
    const old = await approved();
    const live = await filed(action('{"n":"live"}'));
    await hub.close();
    const path = join(dir, "connections", "asks.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.asks.find((s: any) => s.ask.id === old.id).retired = true;
    writeFileSync(path, JSON.stringify(file));
    hub = await start();
    expect(readFileSync(path, "utf8")).not.toContain("secret-argument");
    expect((await listed()).map((a) => a.id)).toEqual([live.id]);
    expect((await claim(old)).status).toBe(404);
  });

  it("still answers when an earlier hub's calls cannot be removed from the file, and removes them with the next write", async () => {
    const old = await approved();
    const live = await filed(action('{"n":"live"}'));
    await hub.close();
    const path = join(dir, "connections", "asks.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.asks.find((s: any) => s.ask.id === old.id).retired = true;
    writeFileSync(path, JSON.stringify(file));
    mkdirSync(join(`${path}.tmp`, "in-the-way"), { recursive: true });
    hub = await start();
    expect((await listed()).map((a) => a.id)).toEqual([live.id]);
    expect(readFileSync(path, "utf8")).toContain("secret-argument");
    rmSync(`${path}.tmp`, { recursive: true, force: true });
    await filed(action('{"n":"next"}'));
    expect(readFileSync(path, "utf8")).not.toContain("secret-argument");
  });

  it("names the connection from its own records, only to the owner, and flags a name two connections share", async () => {
    const add = async (id: string, name: string) => {
      const changeId = `ch-${id}`;
      await ok(owner, "POST", `${W1}/connections`, { id, changeId, service: "other", name, url: "https://tools.example.com/mcp", fingerprint, sealed: "v1.S" });
      await ack(changeId);
      await ok(w1, "PUT", `${W1}/connections/${id}/catalogue`, {
        capturedAt: "2026-01-01T00:00:00.000Z",
        tools: [{ name: "write", hash: HASH, description: "d", hints: {}, schemaBytes: 2 }],
      });
      await ok(owner, "PUT", `${W1}/connections/${id}/rules`, { rules: [{ tool: "write", mode: "ask", hash: HASH }] });
    };
    const first = await filed();
    const nameOf = async (who: Record<string, string>, id: string) => (await ok(who, "GET", `/v1/work/requests/${id}`)).request.connection;
    expect(await nameOf(owner, first.id)).toEqual({ name: "Acme" });
    await add("cn-b", "Acme personal");
    const second = await filed(action(undefined, { connectionId: "cn-b" }));
    expect(await nameOf(owner, second.id)).toEqual({ name: "Acme personal" });
    await add("cn-c", " acme ");
    expect(await nameOf(owner, first.id)).toEqual({ name: "Acme", sameName: true });
    const listedRequests = (await ok(owner, "GET", "/v1/work/requests?include=tool_call")).requests;
    expect(listedRequests[0].connection).toEqual({ name: "Acme", sameName: true });
    const own = bearer(createTokenStore(dir).issue("wolf:w1@h1", "w").token);
    for (const who of [nonOwner(), own]) expect(await nameOf(who, first.id)).toBeUndefined();
  });

  it("lets no other attempt claim a call once one has, in any later state or after a restart", async () => {
    const claimed = [];
    for (const n of [1, 2, 3]) {
      const ask = await approved(action(`{"n":${n}}`));
      await claim(ask);
      claimed.push(ask);
    }
    const [lost, done, unsent] = claimed as [(typeof claimed)[0], (typeof claimed)[0], (typeof claimed)[0]];
    const refusedToOthers = async (state: string, ask: (typeof claimed)[0]) => {
      expect(await stateOf(ask.id)).toBe(state);
      expect((await claim(ask, "attempt-2")).status, state).toBe(409);
      await hub.close();
      hub = await start();
      expect((await claim(ask, "attempt-2")).status, `${state} after a restart`).toBe(409);
      expect(await stateOf(ask.id)).toBe(state);
    };
    await refusedToOthers("sending", lost);
    await result(done.id, { state: "done", serviceError: false });
    await refusedToOthers("done", done);
    await result(unsent.id, { state: "not_sent" });
    await refusedToOthers("not_sent", unsent);
    clock += 10 * 60_000;
    await refusedToOthers("unknown", lost);
    expect((await listed()).find((a) => a.id === lost.id).reason).toBe(
      "No result was reported, so the call may or may not have gone out. Check the service before doing anything else.",
    );
    await result(lost.id, { state: "unknown", reason: "no answer" });
    await refusedToOthers("unknown", lost);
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
    expect((await call(owner, "GET", "/v1/work/requests?include=tool_call")).status).toBe(502);
    await ok(owner, "GET", "/v1/work/requests?include=message");
    await ok(owner, "GET", "/v1/needs-you?include=tool_call");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect(readFileSync(join(dir, "connections", "asks.json"), "utf8")).toBe("{");
  });
});

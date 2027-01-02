import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helperTokenSealContext, keyFingerprint, seal, unseal } from "@wolfpack/client/runtime";
import { loadState } from "@wolfpack/helper";
import { definitionHash } from "@wolfpack/gateway/definition-hash";
import { TOOL_ASK_SENDING_UNKNOWN_MS, toolAskDigestInput } from "@wolfpack/protocol";
import { helperKeySealContext, StatementSchema, type Statement } from "@wolfpack/protocol/helper";
import type { HelperAskBody } from "@wolfpack/protocol/helper-link";
import { loadOrCreateHelperKey } from "../../adapters/helper-key.js";
import { createHelperStore } from "../../services/helpers/helper-store.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createLockedHelper, type Delivered } from "../../testing/locked-helper.js";
import { bearer, registerWolfOnHost, standardCast } from "../../testing/tokens.js";

const HOUR = 60 * 60_000;
const START = Date.UTC(2026, 0, 1, 12);
const HASH = "sha256:0123456789abcdef";
const URL_A = "https://tools.example.com/mcp";
const WOLVES = [
  { user: "alpha", wolfIds: ["w1"] },
  { user: "beta", wolfIds: ["w3"] },
];
const ASK_ID = "ask-11111111-2222-3333-4444-555555555555";

let dir = "";
let hub: HubServer;
let owner: Record<string, string>;
let token: Record<string, string>;
let wolfToken: Record<string, string>;
let fingerprint = "";
let helper: Awaited<ReturnType<typeof createLockedHelper>>;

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
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}

async function fetchChanges(): Promise<{ changes: Delivered[]; declined: string[] }> {
  return ok(token, "GET", "/v1/helper/changes");
}
const statementOf = (c: Delivered): Statement => StatementSchema.parse(JSON.parse(c.statement));
const sent = async () => (await fetchChanges()).changes.map(statementOf);

async function pump() {
  for (let round = 0; round < 8; round++) {
    for (const a of await helper.unsent()) {
      await ok(token, "POST", "/v1/helper/ack", a);
      await helper.taken(a);
    }
    const { changes } = await fetchChanges();
    if (!changes.length) return;
    for (const c of changes) {
      const a = await helper.handle(c);
      await ok(token, "POST", "/v1/helper/ack", a);
      await helper.taken(a);
    }
  }
}
const sealKey = (user: string, id: string, changeId: string) => {
  const slot = { hostId: "h1", user, changeId, service: id, serviceKind: "other", address: URL_A, header: "Authorization" };
  return seal(helper.publicKey, { ...helperKeySealContext(slot), key: "made-up-key", issuedAt: Date.now() });
};
function fixRandomGeneration(user: string, id: string) {
  const store = createHelperStore(dir);
  const record = store.read("helper-1")!;
  record.held.find((h) => h.user === user && h.service === id)!.keySha = "a".repeat(64);
  store.save(record);
}
async function connect(wolf: string, user: string, id: string) {
  const changeId = `ch-${id}`;
  const sealed = await sealKey(user, id, changeId);
  await ok(owner, "POST", `/v1/wolves/${wolf}/connections`, {
    ...{ id, service: "other", name: id, url: URL_A, keyHeader: "Authorization", runsOn: "helper" },
    changeId,
    fingerprint,
    sealed,
  });
  await pump();
  for (const w of helper.waiting) await helper.approve(w.changeId);
  await pump();
  await ok(token, "PUT", "/v1/helper/catalogue", {
    user,
    service: id,
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: ["read", "write"].map((name) => ({ name, hash: HASH, description: "d", hints: {}, schemaBytes: 2 })),
  });
  await putRules(wolf, id, "ask");
  await pump();
  for (const w of helper.waiting) await helper.approve(w.changeId);
  await pump();
  fixRandomGeneration(user, id);
}
const putRules = (wolf: string, id: string, mode: "ask" | "off") =>
  ok(owner, "PUT", `/v1/wolves/${wolf}/connections/${id}/rules`, {
    rules: ["read", "write"].map((tool) => (mode === "off" ? { tool, mode } : { tool, mode, hash: HASH })),
  });

const askBody = (extra: Partial<HelperAskBody> = {}): HelperAskBody => ({
  id: ASK_ID,
  user: "alpha",
  service: "cn-a",
  tool: "write",
  definition: HASH,
  argsJson: '{"to":"someone"}',
  address: URL_A,
  keyGeneration: "a".repeat(64),
  thread: "thread-of-the-wolf",
  state: "pending",
  filedAt: START,
  expiresAt: START + 23 * HOUR,
  ...extra,
});
const put = (extra: Partial<HelperAskBody> = {}, who = token) => call(who, "PUT", "/v1/helper/ask", askBody(extra));
const report = async (extra: Partial<HelperAskBody> = {}) => expect((await put(extra)).status).toBe(200);
const cards = async (status = "pending") => (await ok(owner, "GET", `/v1/work/requests?status=${status}&include=tool_call`)).requests as any[];
const card = async (id = ASK_ID) => (await ok(owner, "GET", `/v1/work/requests/${id}`)).request;
const askId = (n: number) => `ask-${n}`;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  dir = mkdtempSync(join(tmpdir(), "hubd-helper-asks-"));
  hub = await createHubServer({ dataDir: dir, port: 0 });
  const cast = await standardCast(hub);
  ({ operator: owner, wolf: wolfToken } = cast);
  await registerWolfOnHost(hub, owner, "w3", "h1");
  helper = await createLockedHelper(join(dir, "locked"), { hostId: "h1", helperId: "helper-1", wolves: WOLVES });
  fingerprint = await keyFingerprint(helper.publicKey);
  loadOrCreateHelperKey(dir);
  token = await enrol("helper-1", true);
  await connect("w1", "alpha", "cn-a");
});
afterEach(async () => {
  await hub.close();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function enrol(helperId: string, first = false) {
  const { code } = createHelperStore(dir).mintCode("h1");
  const enrolled = await ok({}, "POST", "/v1/helper/enrol", { code, hostId: "h1", helperId, publicKey: helper.publicKey, wolves: WOLVES });
  const state = loadState(join(dir, "locked"), "helper-1");
  if (!state.ok) throw new Error(state.reason);
  if (first) helper.start(enrolled.hubKey);
  const context = helperTokenSealContext({ hostId: "h1", helperId });
  return bearer((await unseal(state.privateKey, enrolled.sealedToken, context)).key);
}

describe("a helper's Ask first request on the hub", () => {
  it("shows the owner a card for the connection's agent, naming the Linux user and not the asking thread", async () => {
    await report();
    const [found] = await cards();
    expect(found).toMatchObject({
      id: ASK_ID,
      helperUser: "alpha",
      requestedBy: { wolf: "w1" },
      ask: {
        state: "pending",
        expiresAt: "2026-01-02T11:00:00.000Z",
        action: { wolf: "w1", connectionId: "cn-a", origin: "https://tools.example.com", tool: "write", argsJson: '{"to":"someone"}' },
      },
    });
    expect(found.requestedBy.thread).toBeUndefined();
    expect(found.ask.digest).toBe("91e38186e47c039c90ca0294234df00f9db778f687aa61155298753124c5efe4");
  });

  it("answers 503 while the pack's blocks cannot be read, and shows the card when the request is sent again", async () => {
    const pack = join(dir, "pack", "pack.yaml");
    const before = readFileSync(pack);
    writeFileSync(pack, "{");
    expect((await put()).status).toBe(503);
    writeFileSync(pack, before);
    expect(await cards()).toEqual([]);
    await report();
    expect(await cards()).toHaveLength(1);
  });

  it("keeps an id's content and refuses an id that is another helper's", async () => {
    await report();
    expect((await put({ argsJson: '{"to":"another"}' })).status).toBe(409);
    expect((await put({ expiresAt: START + 22 * HOUR })).status).toBe(409);
    await report({ thread: "another-thread" });
    expect((await card()).ask.action.argsJson).toBe('{"to":"someone"}');
    const next = await enrol("helper-2");
    await ok(next, "GET", "/v1/helper/changes");
    expect((await put({}, next)).status).toBe(409);
  });

  it("refuses a user or a service that is not this helper's, and a tool that is not Ask first", async () => {
    expect((await put({ user: "beta" })).status).toBe(409);
    expect((await put({ service: "cn-none" })).status).toBe(409);
    expect((await put({ address: "https://other.example.com/mcp" })).status).toBe(409);
    await putRules("w1", "cn-a", "off");
    expect((await put()).status).toBe(409);
    expect(await cards()).toEqual([]);
  });

  it("refuses times it cannot believe", async () => {
    expect((await put({ expiresAt: START + 25 * HOUR })).status).toBe(400);
    expect((await put({ expiresAt: START })).status).toBe(400);
    expect((await put({ filedAt: Number.MAX_SAFE_INTEGER })).status).toBe(400);
    expect((await put({ filedAt: 0 })).status).toBe(400);
    expect(await cards()).toEqual([]);
  });

  it("lets no wolf or worker token read, decide, claim or report it, and keeps it out of the agent's own calls", async () => {
    expect((await put({}, wolfToken)).status).toBe(401);
    await report();
    expect((await call(wolfToken, "GET", `/v1/work/requests/${ASK_ID}`)).status).toBe(403);
    expect((await call(wolfToken, "GET", "/v1/work/requests?status=pending&include=tool_call")).status).toBe(403);
    expect((await call(wolfToken, "POST", `/v1/work/requests/${ASK_ID}/approve`)).status).toBe(403);
    expect((await ok(wolfToken, "GET", "/v1/wolves/w1/tool-asks")).asks).toEqual([]);
    const digest = (await card()).ask.digest;
    expect((await call(wolfToken, "POST", `/v1/wolves/w1/tool-asks/${ASK_ID}/claim`, { attempt: "attempt-1", digest })).status).toBe(404);
    const result = { state: "done", attempt: "attempt-1", serviceError: false };
    expect((await call(wolfToken, "POST", `/v1/wolves/w1/tool-asks/${ASK_ID}/result`, result)).status).toBe(404);
  });

  it("holds at most 10 open asks of a Linux user", async () => {
    for (let n = 0; n < 10; n++) await report({ id: askId(n) });
    expect((await put({ id: askId(10) })).status).toBe(409);
    await report({ id: askId(0), state: "void" });
    await report({ id: askId(10) });
  });
});

describe("what limits and blocks do to a helper's requests", () => {
  it("holds at most 100 open requests of one helper", async () => {
    await report();
    await hub.close();
    const file = join(dir, "connections", "asks.json");
    const [stored] = JSON.parse(readFileSync(file, "utf8")).asks;
    const asks = Array.from({ length: 100 }, (_, n) => ({
      ...stored,
      ask: { ...stored.ask, id: askId(n) },
      helper: { ...stored.helper, user: `user${n}` },
    }));
    writeFileSync(file, JSON.stringify({ asks }));
    hub = await createHubServer({ dataDir: dir, port: 0 });
    expect((await put({ id: askId(100) })).status).toBe(409);
  });

  it("leaves the agent all its own places", async () => {
    for (let n = 0; n < 10; n++) await report({ id: askId(n) });
    const path = "/v1/wolves/w1";
    const key = (await ok(wolfToken, "PUT", `${path}/connection-key`, { publicKey: "A".repeat(43) })).fingerprint;
    const own = { id: "cn-own", service: "other", name: "Own", url: URL_A, changeId: "ch-own", fingerprint: key, sealed: "v1.SEALED" };
    await ok(owner, "POST", `${path}/connections`, own);
    await ok(wolfToken, "POST", `${path}/connection-changes/ch-own/ack`, { ok: true });
    const tools = [{ name: "write", hash: HASH, description: "d", hints: {}, schemaBytes: 2 }];
    await ok(wolfToken, "PUT", `${path}/connections/cn-own/catalogue`, { capturedAt: "2026-01-01T00:00:00.000Z", tools });
    await ok(owner, "PUT", `${path}/connections/cn-own/rules`, { rules: [{ tool: "write", mode: "ask", hash: HASH }] });
    const action = {
      ...{ wolf: "w1", connectionId: "cn-own", service: "other" as const, origin: "https://tools.example.com", tool: "write" },
      ...{ definitionHash: HASH, credentialGeneration: "g1", argsJson: "{}", summary: "Write", emailGuests: false },
    };
    await ok(wolfToken, "POST", `${path}/tool-asks`, { action, digest: definitionHash(toolAskDigestInput(action)) });
  });

  it("voids a waiting request the pack now blocks, and does not file it anew", async () => {
    await report();
    await block();
    expect(await stateOf()).toBe("void");
    expect((await put({ id: askId(2) })).status).toBe(409);
  });
});

const approve = (id = ASK_ID) => call(owner, "POST", `/v1/work/requests/${id}/approve`);
const ackAs = async (s: Statement, outcome: "applied" | "refused", code?: string) =>
  ok(token, "POST", "/v1/helper/ack", {
    changeId: s.changeId,
    version: outcome === "applied" ? s.version : s.version - 1,
    outcome,
    ...(code ? { code } : {}),
  });
const askFor = async (id = ASK_ID) => {
  await report({ id });
  expect((await approve(id)).status).toBe(200);
};
const one = async () => {
  const [s, ...more] = await sent();
  expect(more).toEqual([]);
  return s!;
};
const stateOf = async (id = ASK_ID) => (await card(id)).ask.state;

describe("the owner's approval of a helper's request", () => {
  it("goes out signed over the digest of the stored request, ending when the request does", async () => {
    await askFor();
    const s = await one();
    expect(s).toMatchObject({
      user: "alpha",
      wolves: ["w1"],
      expiresAt: START + 23 * HOUR,
      change: { kind: "approval", digest: "91e38186e47c039c90ca0294234df00f9db778f687aa61155298753124c5efe4" },
    });
    expect(await one()).toEqual(s);
  });

  it("is followed by the next one, each accepted in turn", async () => {
    await askFor(askId(1));
    await askFor(askId(2));
    const first = await one();
    await ackAs(first, "applied");
    const second = await one();
    await ackAs(second, "applied");
    expect(await sent()).toEqual([]);
    expect([second.version - first.version, first.change.kind, second.change.kind]).toEqual([1, "approval", "approval"]);
    expect(first.change).not.toEqual(second.change);
    expect(await stateOf(askId(1))).toBe("approved");
  });

  it("waits behind a disconnect, and is not replaced by it", async () => {
    await connect("w3", "beta", "cn-b");
    await askFor();
    await ok(owner, "DELETE", "/v1/wolves/w3/connections/cn-b");
    const first = await one();
    expect(first.change).toEqual({ kind: "disconnect", service: "cn-b" });
    await ackAs(first, "applied");
    expect((await one()).change.kind).toBe("approval");
  });

  const LATE_REPORTS = [
    ["no-such-ask", "done"],
    ["no-such-ask", "void"],
    ["expired", "done"],
    ["expired", "void"],
  ] as const;
  it.each(LATE_REPORTS)("reads unknown when a redelivery is refused (%s), until the helper reports %s", async (code, state) => {
    await askFor();
    await one();
    await ackAs(await one(), "refused", code);
    expect(await stateOf()).toBe("unknown");
    await report({ state, ...(state === "done" ? { serviceError: false } : {}) });
    expect(await stateOf()).toBe(state);
  });

  it("stays unknown when a call heard as sending times out and is then reported void, until it reads done", async () => {
    await askFor();
    await one();
    await report({ state: "sending" });
    vi.setSystemTime(START + TOOL_ASK_SENDING_UNKNOWN_MS);
    expect(await stateOf()).toBe("unknown");
    await report({ state: "void" });
    expect(await stateOf()).toBe("unknown");
    await report({ state: "done", serviceError: false });
    expect(await stateOf()).toBe("done");
  });

  it("stays unknown when a call is heard as sending after a refused approval and then reported void, until it reads done", async () => {
    await askFor();
    await one();
    await ackAs(await one(), "refused", "expired");
    await report({ state: "sending" });
    await report({ state: "void" });
    expect(await stateOf()).toBe("unknown");
    await report({ state: "done", serviceError: false });
    expect(await stateOf()).toBe("done");
  });

  it("is dropped when the helper could not save it and something waits to be taken away", async () => {
    await connect("w3", "beta", "cn-b");
    await askFor();
    const s = await one();
    await ok(owner, "DELETE", "/v1/wolves/w3/connections/cn-b");
    await ackAs(s, "refused", "unsaved");
    expect((await one()).change).toEqual({ kind: "disconnect", service: "cn-b" });
    expect(await stateOf()).toBe("unknown");
  });

  it("reads unknown when the helper says the version is wrong, and is never signed again", async () => {
    await askFor();
    await ackAs(await one(), "refused", "wrong-version");
    expect(await sent()).toEqual([]);
    expect(await stateOf()).toBe("unknown");
    expect((await card()).ask.reason).not.toContain("Nothing was sent");
    await report({ state: "done", serviceError: false });
    expect(await stateOf()).toBe("done");
  });

  it("is not expired or voided by the hub once signed, and reads unknown without a report", async () => {
    await askFor();
    await one();
    await putRules("w1", "cn-a", "off");
    vi.setSystemTime(START + 23 * HOUR);
    expect(await stateOf()).toBe("approved");
    vi.setSystemTime(START + 24 * HOUR);
    expect(await stateOf()).toBe("unknown");
    await report({ state: "done", serviceError: true });
    expect((await card()).ask).toMatchObject({ state: "done", serviceError: true });
  });

  it("is not sent again once the helper has reported the call", async () => {
    await askFor();
    const s = await one();
    await report({ state: "sending" });
    expect(await sent()).toEqual([]);
    expect(await stateOf()).toBe("sending");
    await report({ state: "done", serviceError: false });
    await putRules("w1", "cn-a", "off");
    expect((await one()).version).toBe(s.version + 1);
  });

  it("is never signed for a request whose tool was turned off first, and a report of a sent call is not believed", async () => {
    await askFor();
    await putRules("w1", "cn-a", "off");
    expect((await sent()).map((s) => s.change.kind)).toEqual(["rules"]);
    expect(await stateOf()).toBe("void");
    await report({ state: "done", serviceError: false });
    expect(await stateOf()).toBe("void");
  });

  it("is not carried over to a new enrolment, where the old helper's id is refused", async () => {
    await askFor();
    await one();
    const next = await enrol("helper-2");
    const changes = (await ok(next, "GET", "/v1/helper/changes")).changes as Delivered[];
    expect(changes.map((c) => statementOf(c).change.kind)).not.toContain("approval");
    expect((await put({ state: "done" }, next)).status).toBe(409);
  });
});

const etag = async () => ({ "If-Match": (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")! });
const block = async () => ok({ ...owner, ...(await etag()) }, "PATCH", "/v1/pack", { patch: { serviceBlocks: [{ service: "https://tools.example.com" }] } });
const TAKES_AWAY = [
  ["a disconnect", "disconnect", () => ok(owner, "DELETE", "/v1/wolves/w1/connections/cn-a")],
  ["a block", "blocks", block],
  ["Off", "rules", () => putRules("w1", "cn-a", "off")],
] as const;

describe("an approval on its way when the owner takes access away", () => {
  it.each(TAKES_AWAY)("is not sent again: %s goes out in its place", async (_name, kind, takeAway) => {
    await askFor();
    const approval = await one();
    await takeAway();
    const narrowing = await one();
    expect([narrowing.change.kind, narrowing.version]).toEqual([kind, approval.version]);
  });

  it.each(TAKES_AWAY)("leaves %s to arrive after a helper that had taken it", async (_name, kind, takeAway) => {
    await askFor();
    const approval = await one();
    await takeAway();
    const first = await one();
    await ok(token, "POST", "/v1/helper/ack", { changeId: first.changeId, version: approval.version, outcome: "refused", code: "wrong-version" });
    const again = await one();
    expect([again.change.kind, again.version]).toEqual([kind, approval.version + 1]);
  });

  it("makes way for a disconnect of another connection too", async () => {
    await connect("w3", "beta", "cn-b");
    await askFor();
    await one();
    await ok(owner, "DELETE", "/v1/wolves/w3/connections/cn-b");
    expect((await one()).change).toEqual({ kind: "disconnect", service: "cn-b" });
  });

  it("is not sent again once the tool's definition changed, and the helper is told to drop the request", async () => {
    await askFor();
    await one();
    const tools = ["read", "write"].map((name) => ({ name, hash: "sha256:fedcba9876543210", description: "d", hints: {}, schemaBytes: 2 }));
    await ok(token, "PUT", "/v1/helper/catalogue", { user: "alpha", service: "cn-a", capturedAt: "2026-01-01T00:00:00.000Z", tools });
    expect(await fetchChanges()).toEqual({ changes: [], declined: [ASK_ID] });
    expect(await stateOf()).toBe("approved");
  });

  it("is still signed while a disconnect the helper refused is not due again", async () => {
    await connect("w3", "beta", "cn-b");
    await ok(owner, "DELETE", "/v1/wolves/w3/connections/cn-b");
    await ackAs(await one(), "refused", "bad-signature");
    await askFor();
    const approval = await one();
    expect(approval.change.kind).toBe("approval");
    await ackAs(approval, "refused", "unsaved");
    expect(await one()).toEqual(approval);
  });
});

async function breakFileAndRestart(...path: string[]) {
  await hub.close();
  writeFileSync(join(dir, ...path), "{");
  hub = await createHubServer({ dataDir: dir, port: 0 });
}

describe("a fault in what the hub keeps about requests", () => {
  const disconnect = () => ok(owner, "DELETE", "/v1/wolves/w1/connections/cn-a");

  it("does not hold up a disconnect when the requests cannot be read", async () => {
    await askFor();
    await one();
    await disconnect();
    await breakFileAndRestart("connections", "asks.json");
    const delivery = await fetchChanges();
    expect([delivery.changes.map((c) => statementOf(c).change.kind), delivery.declined]).toEqual([["disconnect"], []]);
  });

  it("does not send a signed approval again while the requests cannot be read", async () => {
    await askFor();
    await one();
    await breakFileAndRestart("connections", "asks.json");
    expect(await fetchChanges()).toEqual({ changes: [], declined: [] });
  });

  it("does not send a signed approval again while the pack's blocks cannot be read", async () => {
    await askFor();
    await one();
    writeFileSync(join(dir, "pack", "pack.yaml"), "{");
    expect(await sent()).toEqual([]);
  });

  it("does not hold up a disconnect when another agent's connections cannot be read", async () => {
    await connect("w3", "beta", "cn-b");
    await askFor(askId(1));
    await ackAs(await one(), "applied");
    await report({ id: askId(2), user: "beta", service: "cn-b" });
    await disconnect();
    expect((await approve(askId(2))).status).toBe(200);
    await breakFileAndRestart("connections", "w3", "state.json");
    expect((await sent()).map((s) => s.change.kind)).toEqual(["disconnect"]);
  });
});

describe("an approval the hub cannot mark as signed", () => {
  it("is not delivered until it can, and is signed only once", async () => {
    await askFor();
    const asks = join(dir, "connections", "asks.json");
    const inTheWayOfTheWrite = `${asks}.tmp`;
    mkdirSync(inTheWayOfTheWrite);
    expect((await fetchChanges()).changes).toEqual([]);
    rmdirSync(inTheWayOfTheWrite);
    vi.setSystemTime(START + 60_000);
    const approval = await one();
    expect([approval.change.kind, (approval as { issuedAt: number }).issuedAt]).toEqual(["approval", START]);
    await putRules("w1", "cn-a", "off");
    expect(await stateOf()).toBe("approved");
  });
});

describe("a request made with a key that has since been replaced", () => {
  it("is void at once, and only the new key's requests are filed", async () => {
    await report();
    const changeId = "ch-key2";
    const sealed = await sealKey("alpha", "cn-a", changeId);
    await ok(owner, "PUT", "/v1/wolves/w1/connections/cn-a/key", { changeId, fingerprint, sealed });
    await pump();
    for (const w of helper.waiting) await helper.approve(w.changeId);
    await pump();
    expect(await stateOf()).toBe("void");
    expect((await put({ id: askId(2) })).status).toBe(409);
    await report({ id: askId(3), keyGeneration: createHash("sha256").update(sealed).digest("hex") });
    expect(await stateOf(askId(3))).toBe("pending");
  });
});

describe("a signed request that only the hub calls unknown", () => {
  it("is pruned like other finished ones once no report is to be expected", async () => {
    await askFor(askId(0));
    await ackAs(await one(), "refused", "expired");
    const later = START + 73 * HOUR;
    vi.setSystemTime(later);
    for (let n = 1; n <= 100; n++) {
      await report({ id: askId(n), filedAt: later, expiresAt: later + HOUR });
      await ok(owner, "POST", `/v1/work/requests/${askId(n)}/reject`, {});
    }
    expect((await call(owner, "GET", `/v1/work/requests/${askId(0)}`)).status).toBe(404);
  });
});

const decline = (id = ASK_ID) => ok(owner, "POST", `/v1/work/requests/${id}/reject`, {});
const declined = async () => (await fetchChanges()).declined;

describe("a helper's request that will not be approved", () => {
  it("is delivered as declined until the helper reports it finished", async () => {
    await report();
    await decline();
    expect(await declined()).toEqual([ASK_ID]);
    expect(await declined()).toEqual([ASK_ID]);
    await report({ state: "declined" });
    expect(await declined()).toEqual([]);
    expect(await stateOf()).toBe("declined");
  });

  it("is delivered too when the hub voided it, and no longer once it has expired", async () => {
    await report();
    await putRules("w1", "cn-a", "off");
    expect(await declined()).toEqual([ASK_ID]);
    vi.setSystemTime(START + 23 * HOUR);
    expect(await declined()).toEqual([]);
  });

  it("is delivered as declined while the pack's blocks cannot be read", async () => {
    await report();
    await decline();
    writeFileSync(join(dir, "pack", "pack.yaml"), "{");
    expect(await declined()).toEqual([ASK_ID]);
  });

  it("never makes a delivery too long to read, and leaves out the oldest", async () => {
    for (let n = 0; n < 101; n++) {
      if (n === 100) vi.setSystemTime(START + 1000);
      await report({ id: askId(n) });
      await decline(askId(n));
    }
    await ok(owner, "DELETE", "/v1/wolves/w1/connections/cn-a");
    const delivery = await fetchChanges();
    expect(delivery.declined).toHaveLength(100);
    expect(delivery.declined[0]).toBe(askId(100));
    expect(delivery.changes.map((c) => statementOf(c).change.kind)).toEqual(["disconnect"]);
  });
});

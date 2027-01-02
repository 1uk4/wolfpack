import { helperTokenSealContext, seal } from "@wolfpack/client/runtime";
import { helperAskDigestText, type HelperAskBody } from "@wolfpack/protocol/helper-link";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallFailed, type ServiceBackend } from "./backend.js";
import type { Config } from "./config.js";
import { enrol, takeEnrolment } from "./link.js";
import { type Caller, createService } from "./service.js";
import { initState, loadState, type State } from "./state.js";
import { canonicalJson, helperKeySealContext, signedBytes } from "./statement.js";

const hub = generateKeyPairSync("ed25519");
const config: Config = {
  format: 1,
  hostId: "host-1",
  helperId: "helper-1",
  hubKey: hub.publicKey,
  wolves: [
    { user: "alpha", wolfIds: ["w-1"] },
    { user: "beta", wolfIds: ["w-2"] },
  ],
};
const DEFINITION = "d".repeat(64);
const GENERATION = "a".repeat(64);
const KEY = "k-secret-value";
const connection = { kind: "posthog", key: KEY, address: "https://a.example/mcp", header: "Authorization", sealedSha256: GENERATION };
const service = {
  service: "cn-one",
  connection,
  rules: [
    { tool: "write", mode: "ask" as const, definition: DEFINITION },
    { tool: "read", mode: "allow" as const, definition: DEFINITION },
  ],
};
const alpha: Caller = { operator: false, user: "alpha" };
const beta: Caller = { operator: false, user: "beta" };
const operator: Caller = { operator: true };

let dir: string;
let cfg: Config;
let opened: number;
let ran: number[];
let shut: number[];
let sent: unknown[];
let puts: HelperAskBody[];
let lines: string[];
let putStatus: number | undefined;
let definition: string;
let answer: (signal: AbortSignal) => Promise<unknown>;
let looking: () => Promise<void>;
let taking: () => void;

const backend: ServiceBackend = {
  tool: async () => {
    const session = ++opened;
    await looking();
    return {
      definition,
      run: async (args, signal) => {
        sent.push(args);
        ran.push(session);
        return answer(signal);
      },
      done: async () => void shut.push(session),
    };
  },
  list: async () => ({ tools: [], omitted: 0 }),
};

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "wfh-ask-")), "state");
  sent = [];
  puts = [];
  lines = [];
  putStatus = 200;
  definition = DEFINITION;
  answer = async () => ({ text: "made item 7", isError: false, truncated: false });
  looking = async () => {};
  cfg = config;
  opened = 0;
  ran = [];
  shut = [];
  taking = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  chmodSync(dir, 0o700);
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

const machine = () => {
  const loaded = loadState(dir);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded;
};
const serve = (state: State) =>
  createService({
    config: cfg,
    loaded: { ok: true, state, privateKey: machine().privateKey, publicKey: "", unreadable: 0 },
    stateDir: dir,
    backend,
    log: (line) => void lines.push(line),
    reload: () => cfg,
    putAsk: async (body) => {
      puts.push(body);
      taking();
      return putStatus;
    },
  });
type Helper = ReturnType<typeof createService>;

async function helper(patch: Partial<State> = {}): Promise<Helper> {
  await initState(dir, "helper-1");
  const seeded: Partial<State> = {
    users: [
      { user: "alpha", wolves: ["w-1"], services: [service] },
      { user: "beta", wolves: ["w-2"], services: [service] },
    ],
  };
  return serve({ ...stored(), ...seeded, ...patch });
}
function stored(): State {
  const loaded = loadState(dir);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.state;
}
const restarted = () => serve(stored());

const digestOf = (body: HelperAskBody) => createHash("sha256").update(helperAskDigestText(body)).digest("hex");

function signed(version: number, change: object, { user = "alpha", expiresIn = 600_000, issuedAhead = 0, changeId = randomUUID(), over = {} } = {}) {
  const now = Date.now() + issuedAhead;
  const statement = canonicalJson({
    format: 1,
    hostId: "host-1",
    helperId: "helper-1",
    user,
    wolves: user === "alpha" ? ["w-1"] : ["w-2"],
    version,
    changeId,
    deviceId: "dv-1",
    issuedAt: now,
    expiresAt: now + expiresIn,
    change,
    ...over,
  });
  return { statement, signature: sign(null, signedBytes(statement), hub.privateKey).toString("base64url") };
}
const approvalFor = (body: HelperAskBody, version: number, patch: Partial<HelperAskBody> = {}, user = "alpha") =>
  signed(version, { kind: "approval", digest: digestOf({ ...body, ...patch }) }, { user, expiresIn: body.expiresAt - Date.now() });

const ask = (handle: Helper, args: object = { n: 1 }, caller: Caller = alpha) =>
  handle(caller, { op: "ask", service: "cn-one", tool: "write", args, thread: "t-1" }) as Promise<{ ok: boolean; id: string; state: string; error?: string }>;
const asked = (handle: Helper, id: string, caller: Caller = alpha) => handle(caller, { op: "asked", id });
async function round(handle: Helper) {
  await handle.asks.sync();
  await handle.asks.drain();
}
async function approve(handle: Helper, version = 1) {
  const reply = await handle.deliver(approvalFor(puts.at(-1)!, version));
  await round(handle);
  return reply;
}
const apply = (handle: Helper, change: object, version = 1) => handle(operator, { op: "apply", ...signed(version, change) });

describe("an approved ask", () => {
  it("calls nothing until approved, then calls exactly once, also after a restart", async () => {
    const handle = await helper();
    const { id, state } = await ask(handle);
    await round(handle);
    expect([state, sent.length]).toEqual(["pending", 0]);
    expect(await approve(handle)).toMatchObject({ outcome: "applied" });
    await round(handle);
    const after = restarted();
    await round(after);
    expect(sent).toEqual([{ n: 1 }]);
    expect(await asked(after, id)).toEqual({
      ok: true,
      id,
      state: "done",
      serviceError: false,
      result: { text: "made item 7", isError: false, truncated: false },
    });
  });

  it("is still run when the helper restarts between the approval and the call", async () => {
    const handle = await helper();
    await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    const after = restarted();
    expect(await asked(after, puts[0]!.id)).toMatchObject({ state: "approved" });
    await round(after);
    expect(sent.length).toBe(1);
  });

  it("reads unknown after a stop during the call, and is never sent again", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    answer = () => new Promise(() => {});
    await handle.deliver(approvalFor(puts[0]!, 1));
    await handle.asks.sync();
    await vi.waitFor(() => expect(sent.length).toBe(1));
    const after = restarted();
    await round(after);
    await round(after);
    expect([sent.length, await asked(after, id)]).toEqual([1, { ok: true, id, state: "unknown" }]);
  });

  it("is not sent after a stop between using up the approval and sending", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    let reached = false;
    looking = () => {
      reached = true;
      return new Promise(() => {});
    };
    await handle.deliver(approvalFor(puts[0]!, 1));
    await handle.asks.sync();
    await vi.waitFor(() => expect(reached).toBe(true));
    looking = async () => {};
    const after = restarted();
    await round(after);
    expect([sent.length, stored().approvals, await asked(after, id)]).toEqual([0, [], { ok: true, id, state: "not_sent" }]);
  });

  it("keeps a service's error, also once the result is gone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    answer = async () => ({ text: "no", isError: true, truncated: false });
    const handle = await helper();
    const { id } = await ask(handle);
    await approve(handle);
    vi.setSystemTime(Date.now() + 73 * 60 * 60_000);
    expect(await asked(handle, id)).toEqual({ ok: true, id, state: "done", serviceError: true });
  });

  it("leaves no result on disk after 72 hours, also when nothing else happens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper();
    await ask(handle);
    await approve(handle);
    const held = () => readFileSync(join(dir, "asks", "alpha.json"), "utf8").includes("made item 7");
    const before = held();
    vi.setSystemTime(Date.now() + 73 * 60 * 60_000);
    await round(handle);
    expect([before, held()]).toEqual([true, false]);
  });

  it("is approved also when the helper's clock is a little ahead of the hub's", async () => {
    const handle = await helper();
    await ask(handle);
    const body = puts[0]!;
    const hubNow = Date.now() - 45_000;
    const change = { kind: "approval", digest: digestOf(body) };
    const reply = await handle.deliver(signed(1, change, { issuedAhead: -45_000, expiresIn: body.expiresAt - hubNow }));
    expect(reply).toMatchObject({ outcome: "applied" });
  });
});

describe("an approval", () => {
  it.each<[string, Partial<HelperAskBody>, string?]>([
    ["other arguments", { argsJson: '{"n":2}' }],
    ["another tool", { tool: "read" }],
    ["another user", {}, "beta"],
  ])("is refused for %s", async (_name, patch, user) => {
    const handle = await helper();
    await ask(handle);
    const reply = await handle.deliver(approvalFor(puts[0]!, 1, patch, user));
    await round(handle);
    expect([reply, sent.length]).toMatchObject([{ outcome: "refused", code: "no-such-ask" }, 0]);
  });

  it("is refused for an expired ask, and an ask that expired runs no more", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    vi.setSystemTime(Date.now() + 23 * 60 * 60_000);
    const late = signed(2, { kind: "approval", digest: digestOf(puts[0]!) });
    expect(await handle.deliver(late)).toMatchObject({ code: "no-such-ask" });
    await round(handle);
    expect([sent.length, await asked(handle, id)]).toEqual([0, { ok: true, id, state: "expired" }]);
  });

  it("is taken once and changes no rule", async () => {
    const handle = await helper();
    await ask(handle);
    const approval = approvalFor(puts[0]!, 1);
    await handle.deliver(approval);
    await round(handle);
    await handle(operator, { op: "apply", ...approval });
    await round(handle);
    expect(sent.length).toBe(1);
    expect(await handle(operator, { op: "apply", ...approval })).toEqual({ ok: false, error: "change already used" });
    expect(stored().users[0]!.services[0]!.rules).toEqual(service.rules);
  });

  it("arrives for two asks in a row", async () => {
    const handle = await helper();
    await ask(handle, { n: 1 });
    await ask(handle, { n: 2 });
    await handle.deliver(approvalFor(puts[0]!, 1));
    await handle.deliver(approvalFor(puts[1]!, 2));
    await round(handle);
    expect(sent).toHaveLength(2);
  });

  it("is kept while there is no free place, and used once there is one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper();
    const { id } = await ask(handle);
    let release: () => void = () => {};
    const block = new Promise<unknown>((resolve) => (release = () => resolve({ text: "", isError: false, truncated: false })));
    const usual = answer;
    answer = () => block;
    const calls = Array.from({ length: 8 }, () => handle(alpha, { op: "call", service: "cn-one", tool: "read", args: {} }));
    await vi.waitFor(() => expect(sent.length).toBe(8));
    await approve(handle);
    expect([sent.length, stored().approvals?.length, await asked(handle, id)]).toEqual([8, 1, { ok: true, id, state: "approved" }]);
    release();
    await Promise.all(calls);
    answer = usual;
    vi.setSystemTime(Date.now() + 60_000);
    await round(handle);
    expect(sent.length).toBe(9);
  });
});

describe("an approved ask is not sent", () => {
  const rule = (mode: string, extra: object = {}) => ({ kind: "rules", service: "cn-one", rules: [{ tool: "write", mode, ...extra }] });

  it.each<[string, object]>([
    ["after the rule was turned off", rule("off")],
    ["after the tool was blocked", { kind: "blocks", blocks: [{ service: "cn-one", tool: "write" }] }],
    ["after the connection was removed", { kind: "disconnect", service: "cn-one" }],
  ])("%s", async (_name, change) => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    expect(await apply(handle, change, 2)).toMatchObject({ ok: true });
    await round(handle);
    expect([sent.length, await asked(handle, id)]).toEqual([0, { ok: true, id, state: "void" }]);
  });

  it.each<[string, object]>([
    ["turned off", rule("off")],
    ["blocked", { kind: "blocks", blocks: [{ service: "cn-one", tool: "write" }] }],
  ])("but is stopped, and reads unknown, when the tool is %s while the call runs", async (_name, change) => {
    const handle = await helper();
    const { id } = await ask(handle);
    let call: AbortSignal | undefined;
    answer = (signal) => {
      call = signal;
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    };
    await handle.deliver(approvalFor(puts[0]!, 1));
    await handle.asks.sync();
    await vi.waitFor(() => expect(sent.length).toBe(1));
    await apply(handle, change, 2);
    expect(call!.aborted).toBe(true);
    await handle.asks.drain();
    expect(await asked(handle, id)).toEqual({ ok: true, id, state: "unknown" });
  });

  it.each<[string, object]>([
    ["the key", { sealedSha256: "b".repeat(64) }],
    ["the address", { address: "https://b.example/mcp" }],
  ])("after %s changed", async (_name, patch) => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    const state = stored();
    state.users[0]!.services[0]!.connection = { ...connection, ...patch };
    const after = serve(state);
    await round(after);
    expect([sent.length, await asked(after, id)]).toEqual([0, { ok: true, id, state: "void" }]);
  });

  it("after the tool's definition changed at the service, and its tool list is then read again", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    const stamp = () => handle.connections().find((c) => c.user === "alpha")!.stamp;
    const before = stamp();
    definition = "e".repeat(64);
    await approve(handle);
    expect([sent.length, await asked(handle, id)]).toEqual([0, { ok: true, id, state: "not_sent" }]);
    expect(puts.length).toBe(1);
    expect(handle.asks.reports()).toMatchObject([{ state: "not_sent", reason: "definition-changed" }]);
    expect(stamp()).not.toBe(before);
  });

  it("when the rule is turned off while its tool is being looked up", async () => {
    const handle = await helper();
    await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    looking = async () => void (await apply(handle, rule("off"), 2));
    await round(handle);
    expect(sent).toEqual([]);
  });

  it("when the used approval cannot be saved", async () => {
    const handle = await helper();
    await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    chmodSync(dir, 0o500);
    await round(handle);
    expect(sent).toEqual([]);
  });

  it("once the helper is stopping, and the hub hears one of its agreed reasons", async () => {
    const handle = await helper();
    await ask(handle);
    looking = async () => handle.close();
    await approve(handle);
    expect([sent.length, handle.asks.reports()]).toMatchObject([0, [{ state: "not_sent", reason: "not-sent" }]]);
  });

  it("after the helper was enrolled again", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    await enrolAgain();
    expect(stored().approvals).toEqual([]);
    const after = restarted();
    await round(after);
    expect([sent.length, await asked(after, id)]).toEqual([0, { ok: true, id, state: "void" }]);
    expect(after.asks.reports()).toEqual([]);
  });

  it("once the owner declined it, and the same call is refused for a while", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    handle.asks.declined([id]);
    await round(handle);
    expect([sent.length, await asked(handle, id)]).toEqual([0, { ok: true, id, state: "declined" }]);
    expect(await ask(handle)).toEqual({ ok: false, error: "the owner declined this call" });
  });
});

async function enrolAgain() {
  const signer = generateKeyPairSync("ed25519").publicKey;
  const fingerprint = createHash("sha256")
    .update(signer.export({ type: "spki", format: "der" }))
    .digest("hex");
  const loaded = loadState(dir);
  if (!loaded.ok) throw new Error(loaded.reason);
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { hostId, helperId } = JSON.parse(init.body as string);
    const sealedToken = await seal(loaded.publicKey, { ...helperTokenSealContext({ hostId, helperId }), key: "t".repeat(43), issuedAt: 0 });
    return Response.json({ hubKey: signer.export({ type: "spki", format: "pem" }), sealedToken });
  });
  const identity = { hostId: "host-1", wolves: config.wolves };
  const { helperId } = await enrol(dir, identity, { url: "https://hub.example.test", fingerprint, code: "0".repeat(24) });
  takeEnrolment(dir, helperId);
  vi.unstubAllGlobals();
}

describe("filing an ask", () => {
  it("sends the hub the whole call, living 23 hours, and answers the same call with the same ask", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_900_000_000_000);
    const handle = await helper();
    const first = await ask(handle, { b: 2, a: 1 });
    const again = await ask(handle, { a: 1, b: 2 });
    expect(again.id).toBe(first.id);
    expect(puts).toEqual([
      {
        id: first.id,
        user: "alpha",
        service: "cn-one",
        tool: "write",
        definition: DEFINITION,
        argsJson: '{"a":1,"b":2}',
        address: "https://a.example/mcp",
        keyGeneration: GENERATION,
        thread: "t-1",
        state: "pending",
        filedAt: 1_900_000_000_000,
        expiresAt: 1_900_082_800_000,
      },
    ]);
  });

  it("says it is unsure, not refused, when it fails after the hub took the ask", async () => {
    const handle = await helper();
    // A folder where the ledger writes its next copy makes that write fail.
    taking = () => void mkdirSync(join(dir, "asks", "alpha", "tool-asks.json.tmp"));
    expect(await ask(handle)).toEqual({ ok: false, error: "internal" });
  });

  it("says it is unsure, not refused, when repeating an open ask fails", async () => {
    const handle = await helper();
    await ask(handle);
    answer = async () => {
      mkdirSync(join(dir, "asks", "alpha.json.tmp"));
      return { text: "made item 7", isError: false, truncated: false };
    };
    await approve(handle);
    expect(await ask(handle)).toEqual({ ok: false, error: "internal" });
  });

  it.each<[string, number | undefined]>([
    ["a 409", 409],
    ["a 401", 401],
    ["nothing, there being no link", undefined],
  ])("keeps nothing when the hub does not take it: %s", async (_name, status) => {
    const handle = await helper();
    putStatus = status;
    expect(await ask(handle)).toEqual({ ok: false, error: "the hub did not take the request, nothing was sent" });
    expect(await asked(handle, puts[0]!.id)).toEqual({ ok: false, error: "no such ask" });
    expect(await handle.deliver(approvalFor(puts[0]!, 1))).toMatchObject({ code: "no-such-ask" });
    await round(handle);
    expect([sent.length, handle.asks.reports(), handle.asks.open()]).toEqual([0, [], false]);
  });

  it.each<[string, number]>([
    ["lost", 0],
    ["a 502", 502],
  ])("says the hub did not confirm it when the reply is %s, runs nothing, and sends the same call again", async (_name, status) => {
    const handle = await helper();
    putStatus = status || 200;
    if (!status)
      taking = () => {
        throw new TypeError("fetch failed");
      };
    expect(await ask(handle)).toEqual({
      ok: false,
      error: "the hub did not confirm the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing",
    });
    expect(await handle.deliver(approvalFor(puts[0]!, 1))).toMatchObject({ code: "no-such-ask" });
    putStatus = 200;
    taking = () => {};
    expect(await ask(handle)).toMatchObject({ ok: true, state: "pending" });
    expect([puts.length, sent.length]).toEqual([2, 0]);
  });

  it("says to try later when the hub answers 503, keeps nothing, and sends the same call again", async () => {
    const handle = await helper();
    putStatus = 503;
    expect(await ask(handle)).toEqual({
      ok: false,
      error: "the hub cannot take the request right now, nothing was sent to the service; try again later",
    });
    expect(await handle.deliver(approvalFor(puts[0]!, 1))).toMatchObject({ code: "no-such-ask" });
    putStatus = 200;
    expect(await ask(handle)).toMatchObject({ ok: true, state: "pending" });
    expect([puts.length, sent.length]).toEqual([2, 0]);
  });

  it("says it could not save the request when that fails after the hub took it, and runs nothing", async () => {
    const handle = await helper();
    taking = () => void mkdirSync(join(dir, "asks", "alpha.json.tmp"));
    expect(await ask(handle)).toEqual({
      ok: false,
      error: "the helper could not save the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing",
    });
    rmdirSync(join(dir, "asks", "alpha.json.tmp"));
    expect(await handle.deliver(approvalFor(puts[0]!, 1))).toMatchObject({ code: "no-such-ask" });
    await round(handle);
    expect(sent).toEqual([]);
  });

  it.each<[string, object]>([
    ["the arguments are over 16 KiB", { note: "x".repeat(17_000) }],
    ["the arguments are nested too deeply", JSON.parse(`{"a":${"[".repeat(70)}${"]".repeat(70)}}`)],
  ])("says why it files nothing: %s", async (error, args) => {
    const handle = await helper();
    expect(await ask(handle, args)).toEqual({ ok: false, error });
    expect(puts).toEqual([]);
  });

  it("refuses arguments that contain the key, and lets the key go nowhere", async () => {
    const handle = await helper();
    const reply = await ask(handle, { note: `use ${KEY}` });
    expect(reply).toEqual({ ok: false, error: "the arguments contain the service key" });
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f !== "state.json" && !f.startsWith("machine-key") && f !== "state.spare")
      .map((f) => join(dir, f));
    const held = files.filter((f) => statSync(f).isFile()).map((f) => readFileSync(f, "utf8"));
    expect([puts, lines.join().includes(KEY), held.join().includes(KEY)]).toEqual([[], false, false]);
  });

  it.each<[string, object]>([
    ["a connection whose key has no generation", { sealedSha256: undefined }],
    ["a connection of an unknown kind", { kind: "else" }],
  ])("refuses %s", async (_name, patch) => {
    const handle = await helper({
      users: [{ user: "alpha", wolves: ["w-1"], services: [{ ...service, connection: { ...connection, ...patch } }] }],
    });
    expect(await ask(handle)).toEqual({ ok: false, error: "not supported yet" });
    expect(puts).toEqual([]);
  });

  it("is only for Ask first tools, and a call is still only for allowed ones", async () => {
    const handle = await helper();
    const call = { op: "call", service: "cn-one", tool: "write", args: {} };
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "needs approval" });
    expect(await handle(alpha, { op: "ask", service: "cn-one", tool: "read", args: {} })).toEqual({ ok: false, error: "this tool needs no approval" });
    expect([sent.length, puts.length]).toEqual([0, 0]);
  });

  it("stops at ten open asks of one user, and leaves the other user room", async () => {
    const handle = await helper();
    for (let n = 0; n < 10; n++) expect((await ask(handle, { n })).ok).toBe(true);
    expect(await ask(handle, { n: 10 })).toEqual({ ok: false, error: "too many calls are waiting for the owner" });
    expect((await ask(handle, { n: 0 }, beta)).ok).toBe(true);
  });

  it("says nothing about another user's ask", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    expect(await asked(handle, id, beta)).toEqual({ ok: false, error: "no such ask" });
    expect(await asked(handle, "ask-0", beta)).toEqual({ ok: false, error: "no such ask" });
  });

  it("drops the arguments once the hub took the final state, and reports it until then", async () => {
    const handle = await helper();
    await ask(handle, { secretish: "payload-1" });
    await approve(handle);
    const held = () => readFileSync(join(dir, "asks", "alpha.json"), "utf8");
    const [report] = handle.asks.reports();
    expect(report).toMatchObject({ state: "done", serviceError: false, argsJson: '{"secretish":"payload-1"}' });
    expect(JSON.stringify(report)).not.toContain("made item 7");
    handle.asks.taken(report!);
    expect([handle.asks.reports(), held().includes("payload-1")]).toEqual([[], false]);
  });

  it("refuses everything when the asks are corrupt", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    writeFileSync(join(dir, "asks", "alpha.json"), "{");
    await round(handle);
    expect([sent.length, await asked(handle, id)]).toEqual([0, { ok: false, error: "the asks cannot be used" }]);
  });

  it("refuses only the user whose asks are corrupt", async () => {
    const handle = await helper();
    await ask(handle, { n: 1 }, beta);
    writeFileSync(join(dir, "asks", "beta.json"), "{");
    expect([(await ask(handle)).ok, (await ask(handle, { n: 2 }, beta)).ok]).toEqual([true, false]);
  });

  it("can be enrolled again with corrupt asks, and none of them runs after that", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    const path = join(dir, "asks", "alpha.json");
    writeFileSync(path, "{");
    await enrolAgain();
    const after = restarted();
    await round(after);
    expect([sent.length, await asked(after, id)]).toEqual([0, { ok: false, error: "no such ask" }]);
    expect(readdirSync(join(dir, "asks"))).not.toContain("alpha.json");
  });

  it("tells the hub only a fixed reason code, never what the backend said", async () => {
    const handle = await helper();
    await ask(handle);
    answer = async () => {
      throw new Error(`the service said ${KEY}`);
    };
    await approve(handle);
    const reports = handle.asks.reports();
    expect(reports).toMatchObject([{ state: "unknown", reason: "unsure" }]);
    expect(JSON.stringify(reports)).not.toContain("the service said");
  });

  it("lets a key in the backend's error text reach neither the log, the hub nor the agent", async () => {
    const handle = await helper();
    const { id } = await ask(handle);
    answer = async () => {
      throw new Error(`the service said ${KEY}`);
    };
    await approve(handle);
    const plain = await handle(alpha, { op: "call", service: "cn-one", tool: "read", args: {} });
    expect(plain).toMatchObject({ ok: false, error: "service call failed" });
    expect(ran.length).toBe(2);
    expect(JSON.stringify([lines, puts, handle.asks.reports(), await asked(handle, id), plain])).not.toContain(KEY);
  });

  it("reads a call that may have gone out as unsure, and one refused by the backend as not sent", async () => {
    const handle = await helper();
    const first = await ask(handle, { n: 1 });
    answer = async () => {
      throw new CallFailed(true);
    };
    await approve(handle);
    const second = await ask(handle, { n: 2 });
    answer = async () => {
      throw new CallFailed(false);
    };
    await approve(handle, 2);
    expect([await asked(handle, first.id), await asked(handle, second.id)]).toMatchObject([{ state: "unknown" }, { state: "not_sent" }]);
  });
});

const caller = (user: string): Caller => ({ operator: false, user });
async function crowd(count: number) {
  const users = Array.from({ length: count }, (_, n) => `u${n}`);
  cfg = { ...config, wolves: users.map((user) => ({ user, wolfIds: [`w-${user}`] })) };
  const handle = await helper({ users: users.map((user) => ({ user, wolves: [`w-${user}`], services: [service] })) });
  return { handle, users };
}
const later = () => vi.setSystemTime(Date.now() + 1000);

describe("the limits on asks", () => {
  it("stops at a hundred open asks over all users", async () => {
    const { handle, users } = await crowd(11);
    for (const user of users.slice(0, 10)) for (let n = 0; n < 10; n++) expect((await ask(handle, { n }, caller(user))).ok).toBe(true);
    expect(await ask(handle, { n: 0 }, caller("u10"))).toEqual({ ok: false, error: "too many calls are waiting for the owner" });
  }, 30_000);

  it("stops at 1 MiB of waiting arguments over all users", async () => {
    const { handle, users } = await crowd(7);
    const pad = "x".repeat(16_000);
    const replies: boolean[] = [];
    for (let n = 0; n < 66; n++) replies.push((await ask(handle, { n, pad }, caller(users[Math.floor(n / 10)]!))).ok);
    expect([replies.indexOf(false), replies.length]).toEqual([65, 66]);
  }, 30_000);

  it("keeps the hundred newest finished asks of a user", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper();
    const ids: string[] = [];
    for (let n = 0; n < 101; n++) {
      later();
      const { id } = await ask(handle, { n });
      handle.asks.declined([id]);
      handle.asks.taken(handle.asks.reports()[0]!);
      ids.push(id);
    }
    expect([await asked(handle, ids[0]!), await asked(handle, ids[1]!)]).toMatchObject([{ ok: false }, { state: "declined" }]);
  }, 30_000);

  it("keeps at most 1 MiB of results of a user, the newest ones", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    answer = async () => ({ text: "x".repeat(100_000), isError: false, truncated: false });
    const handle = await helper();
    const ids: string[] = [];
    for (let n = 0; n < 11; n++) {
      later();
      ids.push((await ask(handle, { n })).id);
      await approve(handle, n + 1);
    }
    const has = async (id: string) => "result" in (await asked(handle, id));
    expect([await has(ids[0]!), await has(ids[1]!), await has(ids[10]!)]).toEqual([false, true, true]);
  }, 30_000);
});

describe("an approval is bound", () => {
  it("to its own session: two asks for one tool never mix them, and both are closed", async () => {
    const handle = await helper();
    await ask(handle);
    await ask(handle, { n: 1 }, beta);
    await handle.deliver(approvalFor(puts[0]!, 1));
    await handle.deliver(approvalFor(puts[1]!, 2, {}, "beta"));
    opened = 0;
    shut = [];
    let open: () => void = () => {};
    const both = new Promise<void>((resolve) => (open = resolve));
    looking = () => {
      if (opened === 2) open();
      return both;
    };
    await round(handle);
    expect([ran.toSorted(), shut.toSorted()]).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });

  it("to the wolves of its user: after they changed the ask is void and nothing is sent", async () => {
    const handle = await helper();
    await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    cfg = { ...config, wolves: [{ user: "alpha", wolfIds: ["w-1", "w-9"] }, config.wolves[1]!] };
    const after = restarted();
    await round(after);
    expect([sent.length, after.asks.reports()]).toMatchObject([0, [{ state: "void" }]]);
  });

  it.each([
    ["helper", { helperId: "helper-2" }, "other-helper"],
    ["computer", { hostId: "host-2" }, "other-host"],
  ])("to this %s", async (_name, over, code) => {
    const handle = await helper();
    await ask(handle);
    const reply = await handle.deliver(signed(1, { kind: "approval", digest: digestOf(puts[0]!) }, { over }));
    await round(handle);
    expect([reply, sent.length]).toMatchObject([{ outcome: "refused", code }, 0]);
    const id = puts[0]!.id;
    const saved = { id, ...signed(1, { kind: "approval", digest: digestOf(puts[0]!) }, { over }) };
    const users = [{ user: "alpha", wolves: ["w-1"], services: [service] }];
    const after = serve({ ...stored(), users, approvals: [saved] });
    await round(after);
    expect([sent.length, await asked(after, id)]).toEqual([0, { ok: true, id, state: "pending" }]);
  });

  it("in turn with the changes, so that a change still being applied cannot bring a used one back", async () => {
    const handle = await helper();
    await ask(handle);
    await handle.deliver(approvalFor(puts[0]!, 1));
    const changeId = randomUUID();
    const bound = { service: "cn-two", serviceKind: "posthog", address: "https://a.example/mcp", header: "Authorization", movedFromWolf: true as const };
    const context = helperKeySealContext({ ...bound, privateOrigin: undefined, hostId: "host-1", user: "alpha", changeId });
    const sealed = await seal(machine().publicKey, { ...context, key: "Bearer k-other-key", issuedAt: Date.now() });
    const sealedSha256 = createHash("sha256").update(sealed).digest("hex");
    const change = signed(2, { kind: "key", sealedSha256, ...bound }, { changeId });
    const applying = handle.deliver({ ...change, sealed });
    await round(handle);
    expect(await applying).toMatchObject({ outcome: "waiting" });
    expect([sent.length, stored().approvals]).toEqual([1, []]);
  });
});

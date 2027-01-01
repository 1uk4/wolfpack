import { sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helperTokenSealContext, keyFingerprint, seal, unseal } from "@wolfpack/client/runtime";
import { definitionHash } from "@wolfpack/gateway/definition-hash";
import { loadState } from "@wolfpack/helper";
import { toolAskDigestInput } from "@wolfpack/protocol";
import { canonicalJson, helperKeySealContext, keyCodeOf, signedText, StatementSchema, type Statement } from "@wolfpack/protocol/helper";
import { loadOrCreateHelperKey } from "../../adapters/helper-key.js";
import { createHelperStore } from "../../services/helpers/helper-store.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createLockedHelper, type Answer, type Delivered } from "../../testing/locked-helper.js";
import { bearer, registerWolfOnHost, standardCast } from "../../testing/tokens.js";

const MINUTE = 60_000;
const DAY_AND_MORE = 25 * 60 * MINUTE;
const HASH = "sha256:0123456789abcdef";
const URL_A = "https://tools.example.com/mcp";
const BLOCK = { service: "https://tools.example.com" };
const WOLVES = [
  { user: "alpha", wolfIds: ["w1", "w4"] },
  { user: "beta", wolfIds: ["w3"] },
];
const OTHER_WOLVES = [{ user: "alpha", wolfIds: ["w1"] }, WOLVES[1]!];

let dir = "";
let hub: HubServer;
let owner: Record<string, string>;
let token: Record<string, string>;
let fingerprint = "";
let helper: Awaited<ReturnType<typeof createLockedHelper>>;
let seen: Statement[] = [];

const start = () => createHubServer({ dataDir: dir, port: 0 });
const restart = async () => {
  await hub.close();
  hub = await start();
};
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function call(who: Record<string, string>, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(hub.url + path, {
    method,
    headers: { ...who, ...extra, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function ok(who: Record<string, string>, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const r = await call(who, method, path, body, extra);
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  seen = [];
  dir = mkdtempSync(join(tmpdir(), "hubd-queue-"));
  hub = await start();
  ({ operator: owner } = await standardCast(hub));
  await registerWolfOnHost(hub, owner, "w3", "h1");
  await registerWolfOnHost(hub, owner, "w4", "h1");
  helper = await createLockedHelper(join(dir, "locked"), { hostId: "h1", helperId: "helper-1", wolves: WOLVES });
  fingerprint = await keyFingerprint(helper.publicKey);
  loadOrCreateHelperKey(dir);
  const { code } = createHelperStore(dir).mintCode("h1");
  const enrolled = await ok({}, "POST", "/v1/helper/enrol", { code, hostId: "h1", helperId: "helper-1", publicKey: helper.publicKey, wolves: WOLVES });
  const state = loadState(join(dir, "locked"), "helper-1");
  if (!state.ok) throw new Error(state.reason);
  const context = helperTokenSealContext({ hostId: "h1", helperId: "helper-1" });
  token = bearer((await unseal(state.privateKey, enrolled.sealedToken, context)).key);
  helper.start(enrolled.hubKey);
});
afterEach(async () => {
  await hub.close();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function fetchChanges(): Promise<Delivered[]> {
  const { changes } = (await ok(token, "GET", "/v1/helper/changes")) as { changes: Delivered[] };
  seen.push(...changes.map((c) => StatementSchema.parse(JSON.parse(c.statement))));
  return changes;
}
async function ack(a: Answer) {
  await ok(token, "POST", "/v1/helper/ack", a);
  await helper.taken(a);
}
const judge = async (sent: Delivered[]) => ack(await helper.handle(sent[0]!));
async function resend() {
  for (const a of await helper.unsent()) await ack(a);
}
/** The helper's round. Without `again`, what an earlier round could not send stays unsent. */
async function pump(again = true) {
  for (let round = 0; round < 12; round++) {
    if (again) await resend();
    const changes = await fetchChanges();
    if (!changes.length) return;
    for (const c of changes) await ack(await helper.handle(c));
  }
}
async function report(again = true) {
  if (again) await resend();
  const { version, localDisconnects } = await helper.status();
  await ok(token, "PUT", "/v1/helper/status", { version, waiting: [], localDisconnects, services: [] });
}
const approveAll = async () => {
  for (const w of helper.waiting) await ack(await helper.approve(w.changeId));
};

async function keyBody(changeId: string, user: string, id: string, privateOrigin?: string, moved = false) {
  const extra = privateOrigin === undefined ? {} : { privateOrigin };
  const slot = { hostId: "h1", user, changeId, service: id, serviceKind: "other", address: URL_A, header: "Authorization" };
  const context = helperKeySealContext({ ...slot, ...extra, ...(moved ? { movedFromWolf: true } : {}) });
  return { changeId, fingerprint, sealed: await seal(helper.publicKey, { ...context, key: "made-up-key", issuedAt: Date.now() }), ...extra };
}
const create = async (wolf = "w1", user = "alpha", id = "cn-a") =>
  call(owner, "POST", `/v1/wolves/${wolf}/connections`, {
    id,
    service: "other",
    name: id,
    url: URL_A,
    keyHeader: "Authorization",
    runsOn: "helper",
    ...(await keyBody(`ch-${id}`, user, id)),
  });
const replaceKey = async (changeId: string, privateOrigin?: string) =>
  ok(owner, "PUT", "/v1/wolves/w1/connections/cn-a/key", await keyBody(changeId, "alpha", "cn-a", privateOrigin));
async function connect(wolf = "w1", user = "alpha", id = "cn-a") {
  expect((await create(wolf, user, id)).status).toBe(200);
  await pump();
  await approveAll();
  await report();
  await ok(token, "PUT", "/v1/helper/catalogue", {
    user,
    service: id,
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: ["read", "write"].map((name) => ({ name, hash: HASH, description: "d", hints: {}, schemaBytes: 2 })),
  });
}
const putRules = (list: [string, "allow" | "ask" | "off"][], wolf = "w1", id = "cn-a") =>
  call(owner, "PUT", `/v1/wolves/${wolf}/connections/${id}/rules`, {
    rules: list.map(([tool, mode]) => (mode === "off" ? { tool, mode } : { tool, mode, hash: HASH })),
  });
const rules = async (list: [string, "allow" | "ask" | "off"][]) => expect((await putRules(list)).status).toBe(200);
const remove = (wolf = "w1", id = "cn-a") => ok(owner, "DELETE", `/v1/wolves/${wolf}/connections/${id}`);
const listed = async (wolf = "w1") => (await ok(owner, "GET", `/v1/wolves/${wolf}/connections`)).connections as any[];
const toolModes = async () => (await ok(owner, "GET", "/v1/wolves/w1/connections/cn-a")).tools.map((t: any) => t.mode);
const etag = async () => ({ "If-Match": (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")! });
const blocks = async (list: unknown[]) => ok(owner, "PATCH", "/v1/pack", { patch: { serviceBlocks: list } }, await etag());
const waitingKinds = () => helper.waiting.map((w) => w.change.kind);
const sentOf = (kind: string) => seen.filter((s) => s.change.kind === kind).length;

async function enrolNext() {
  const { code } = createHelperStore(dir).mintCode("h1");
  const next = await ok({}, "POST", "/v1/helper/enrol", { code, hostId: "h1", helperId: "helper-2", publicKey: helper.publicKey, wolves: WOLVES });
  const state = loadState(join(dir, "locked"), "helper-1");
  if (!state.ok) throw new Error(state.reason);
  const context = helperTokenSealContext({ hostId: "h1", helperId: "helper-2" });
  return bearer((await unseal(state.privateKey, next.sealedToken, context)).key);
}
const sentTo = async (who: Record<string, string>) =>
  ((await ok(who, "GET", "/v1/helper/changes")) as { changes: Delivered[] }).changes.map((c) => StatementSchema.parse(JSON.parse(c.statement)).change);

async function disconnectArrives() {
  await pump();
  for (let i = 0; i < 3 && (helper.holds("alpha", "cn-a") || (await listed()).length); i++) {
    later(10 * MINUTE);
    await report();
    await pump();
  }
  expect(helper.holds("alpha", "cn-a"), "the helper still holds the key").toBe(false);
  expect(await listed()).toEqual([]);
}

/** A change the hub does not know of, so that the helper's version runs ahead. */
async function otherChange() {
  const version = helper.version + 1;
  const statement = canonicalJson(
    StatementSchema.parse({
      ...{ format: 1, hostId: "h1", helperId: "helper-1", user: "alpha", wolves: ["w1", "w4"], version, changeId: `ch-other-${version}` },
      deviceId: "d",
      issuedAt: Date.now(),
      expiresAt: Date.now() + MINUTE,
      change: { kind: "blocks", blocks: helper.blocks },
    }),
  );
  const signature = sign(null, Buffer.from(signedText(statement)), loadOrCreateHelperKey(dir).privateKey).toString("base64url");
  await helper.taken(await helper.handle({ statement, signature }));
}

/** Each queues one change and arranges what the helper will answer; returns how to put the arrangement back. */
const ANSWERS = {
  applied: {
    expected: { outcome: "applied" },
    arrange: async () => {
      await rules([["read", "off"]]);
      return () => {};
    },
  },
  waiting: {
    expected: { outcome: "waiting" },
    arrange: async () => {
      await rules([["read", "allow"]]);
      return () => {};
    },
  },
  refused: {
    expected: { outcome: "refused", code: "other-wolves" },
    arrange: async () => {
      await rules([["read", "allow"]]);
      helper.listWolves(OTHER_WOLVES);
      return () => helper.listWolves(WOLVES);
    },
  },
  "wrong-version, helper ahead": {
    expected: { outcome: "refused", code: "wrong-version" },
    arrange: async () => {
      await otherChange();
      await otherChange();
      await rules([["read", "allow"]]);
      return () => {};
    },
  },
  "wrong-version, helper behind": {
    expected: { outcome: "refused", code: "wrong-version" },
    arrange: async () => {
      const restore = helper.backup();
      await rules([["write", "off"]]);
      await pump();
      restore();
      await rules([["read", "off"]]);
      return () => {};
    },
  },
};

const MOMENTS: Record<string, () => Promise<Answer>> = {
  "under way": async () => {
    const sent = await fetchChanges();
    await remove();
    const answer = await helper.handle(sent[0]!);
    await ack(answer);
    return answer;
  },
  "answer lost": async () => {
    const answer = await helper.handle((await fetchChanges())[0]!);
    await remove();
    return answer;
  },
  "hub restarted": async () => {
    const answer = await helper.handle((await fetchChanges())[0]!);
    await restart();
    await remove();
    return answer;
  },
  "helper restarted before judging": async () => {
    const sent = await fetchChanges();
    await remove();
    helper.restart();
    const answer = await helper.handle(sent[0]!);
    await ack(answer);
    return answer;
  },
  "expired after the helper accepted it": async () => {
    const answer = await helper.handle((await fetchChanges())[0]!);
    later(DAY_AND_MORE);
    await fetchChanges();
    await remove();
    return answer;
  },
};

describe("every answer at every moment, then a disconnect", () => {
  const rows = Object.keys(ANSWERS).flatMap((answer) => Object.keys(MOMENTS).map((moment) => [answer as keyof typeof ANSWERS, moment] as const));
  it.each(rows)("%s, %s: the disconnect arrives", async (name, moment) => {
    await connect();
    const undo = await ANSWERS[name].arrange();
    expect(await MOMENTS[moment]!()).toMatchObject(ANSWERS[name].expected);
    undo();
    await disconnectArrives();
  });

  it.each([
    ["before it was sent", 0, 0],
    ["after it expired unseen", DAY_AND_MORE, 1],
  ])("a change overtaken by a disconnect %s", async (_, wait, timesSent) => {
    await connect();
    await rules([["read", "allow"]]);
    if (wait) await fetchChanges();
    later(wait);
    await remove();
    await disconnectArrives();
    expect(sentOf("rules")).toBe(timesSent);
  });
});

describe("sequences the queue must survive", () => {
  it("a refused change with another behind it leaves no gap before a disconnect", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await rules([["write", "allow"]]);
    const sent = await fetchChanges();
    helper.listWolves(OTHER_WOLVES);
    await judge(sent);
    helper.listWolves(WOLVES);
    await pump();
    expect(helper.waiting.map((s) => s.change)).toMatchObject([{ kind: "rules", rules: [{ tool: "write" }] }]);
    await remove();
    await disconnectArrives();
  });

  it("an answer for a change that was replaced meanwhile does not strand what replaced it", async () => {
    await connect();
    await rules([["read", "allow"]]);
    const sent = await fetchChanges();
    await rules([["read", "allow"]]);
    await judge(sent);
    await pump();
    expect(sentOf("rules")).toBe(2);
    await remove();
    await disconnectArrives();
  });

  it("a newer narrowing does not renumber the one under way", async () => {
    await connect();
    await rules([
      ["read", "allow"],
      ["write", "allow"],
    ]);
    await pump();
    await approveAll();
    await rules([["read", "off"]]);
    const sent = await fetchChanges();
    await rules([["write", "off"]]);
    await judge(sent);
    await pump();
    expect(helper.rules("alpha", "cn-a")).toEqual([]);
    expect(await toolModes()).toEqual(["off", "off"]);
    await remove();
    await disconnectArrives();
  });

  it.each(["queued", "under way", "waiting"])("a block removed and added again leaves nothing to confirm (unblock %s)", async (when) => {
    await connect();
    await blocks([BLOCK]);
    await pump();
    expect(helper.blocks).toEqual([BLOCK]);
    await blocks([]);
    let sent: Delivered[] = [];
    if (when !== "queued") sent = await fetchChanges();
    if (when === "waiting") await judge(sent);
    await blocks([BLOCK]);
    if (when === "under way") await judge(sent);
    await pump();
    expect(helper.blocks).toEqual([BLOCK]);
    expect(waitingKinds()).toEqual([]);
    await remove();
    await disconnectArrives();
  });

  it("a disconnect refused for good does not hold up another user's, and is tried again", async () => {
    await connect();
    await connect("w3", "beta", "cn-b");
    helper.listWolves(OTHER_WOLVES);
    await remove();
    await remove("w3", "cn-b");
    await pump();
    expect([helper.holds("alpha", "cn-a"), helper.holds("beta", "cn-b")]).toEqual([true, false]);
    expect((await listed())[0]).toMatchObject({ state: "disconnecting", helperRefusal: "other-wolves", helperRefused: "key" });
    helper.listWolves(WOLVES);
    await disconnectArrives();
  });

  it("a key that expired before it was delivered is dropped and shown", async () => {
    await create();
    later(DAY_AND_MORE);
    expect(await fetchChanges()).toEqual([]);
    expect((await listed())[0]).toMatchObject({ state: "key_failed", helperRefusal: "expired", helperRefused: "key", keyPending: false });
  });

  it("a key accepted, its answer lost past expiry, counts when the answer arrives late", async () => {
    await create();
    await helper.handle((await fetchChanges())[0]!);
    const late = await helper.approve("ch-cn-a");
    later(DAY_AND_MORE);
    await fetchChanges();
    expect((await listed())[0]).toMatchObject({ state: "key_failed", helperRefusal: "expired" });
    await ack(late);
    expect((await listed())[0]).toMatchObject({ state: "connected" });
    await rules([["read", "off"]]);
    await pump();
    expect(seen.at(-1)).toMatchObject({ version: 2, change: { kind: "rules" } });
    await remove();
    await disconnectArrives();
  });

  async function confirmedUnheard(when: string, beforeHubLooks?: () => Promise<unknown>) {
    const first = await helper.handle((await fetchChanges())[0]!);
    if (when === "waiting") await ack(first);
    const late = await helper.approve(first.changeId);
    later(DAY_AND_MORE);
    await beforeHubLooks?.();
    await fetchChanges();
    expect((await listed())[0]).toMatchObject({ waiting: true });
    return late;
  }
  const LATE = ["under way", "waiting"].flatMap((when) => ["before", "after"].map((order) => [when, order] as const));

  it.each(LATE)("an unblock confirmed unheard (%s), blocked again %s the late answer: the helper blocks", async (when, order) => {
    await connect();
    await blocks([BLOCK]);
    await pump();
    await blocks([]);
    const late = await confirmedUnheard(when, order === "before" ? () => blocks([BLOCK]) : undefined);
    if (order === "after") {
      await ack(late);
      await blocks([BLOCK]);
    }
    await pump(false);
    if (order === "before") await ack(late);
    await pump();
    expect(helper.blocks).toEqual([BLOCK]);
    expect(waitingKinds()).toEqual([]);
  });

  it.each(LATE)("an allow confirmed unheard (%s), turned off %s the late answer: the tool is off", async (when, order) => {
    await connect();
    await rules([["read", "allow"]]);
    const late = await confirmedUnheard(when);
    if (order === "after") {
      await ack(late);
      expect(await toolModes()).toEqual(["allow", "off"]);
    }
    await rules([["read", "off"]]);
    await pump(false);
    if (order === "before") await ack(late);
    await pump();
    expect(helper.rules("alpha", "cn-a")).toEqual([]);
    expect(await toolModes()).toEqual(["off", "off"]);
  });

  it("an allow that may have been confirmed is turned into ask first at once", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await confirmedUnheard("waiting");
    await rules([["read", "ask"]]);
    await pump(false);
    expect(helper.rules("alpha", "cn-a")).toEqual([["read", "ask"]]);
    expect(waitingKinds()).toEqual([]);
  });

  it("a late waiting for an expired key keeps it pending, and removing the connection disconnects it", async () => {
    await create();
    const late = await helper.handle((await fetchChanges())[0]!);
    later(DAY_AND_MORE);
    await fetchChanges();
    await ack(late);
    await fetchChanges();
    expect((await listed())[0]).toMatchObject({ waiting: true });
    await remove();
    await disconnectArrives();
    expect(waitingKinds()).toEqual([]);
  });

  const fillMarks = () => {
    const store = createHelperStore(dir);
    const mark = (i: number) => ({
      changeId: `ch-mark-${i}`,
      user: "alpha",
      change: { kind: "rules" as const, service: "cn-x", rules: [{ tool: "t", mode: "allow" as const, definition: HASH }] },
      deviceId: "d",
      narrow: false,
      at: Date.now(),
      version: 0,
      expiresAt: 0,
      statement: "",
      signature: "",
    });
    store.save({ ...store.read("helper-1")!, unknown: Array.from({ length: 64 }, (_, i) => mark(i)) });
  };

  it("with no room for another unknown outcome, refuses the owner's widening and takes a narrowing, ask first among them", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    fillMarks();
    const refused = await putRules([["write", "allow"]]);
    expect([refused.status, refused.body.error.message]).toEqual([409, expect.stringContaining("outcome")]);
    await rules([["read", "ask"]]);
    await pump();
    expect(helper.rules("alpha", "cn-a")).toEqual([["read", "ask"]]);
  });

  it("a key whose outcome is unknown is still disconnected", async () => {
    await create();
    await helper.handle((await fetchChanges())[0]!);
    later(DAY_AND_MORE);
    await fetchChanges();
    await remove();
    await disconnectArrives();
    expect(waitingKinds()).toEqual([]);
  });

  it.each(["ahead", "behind"])("a key refused for wrong-version (helper %s) keeps its change id", async (where) => {
    const restore = helper.backup();
    await connect("w3", "beta", "cn-b");
    if (where === "ahead") await otherChange();
    else restore();
    await create();
    await pump();
    const keys = seen.filter((s) => s.changeId === "ch-cn-a");
    expect(keys.length).toBeGreaterThan(where === "ahead" ? 1 : 0);
    expect(helper.waiting.some((w) => w.changeId === "ch-cn-a")).toBe(where === "ahead");
    expect(new Set(keys.map((s) => s.version)).size).toBe(keys.length);
    await remove();
    await disconnectArrives();
  });

  /** The change under way is answered wrong-version after the owner has asked for something newer. */
  async function overtakenByTheOwner(newer: () => Promise<unknown>) {
    const sent = await fetchChanges();
    await newer();
    await otherChange();
    await judge(sent);
    await pump();
  }

  it("an allow refused for wrong-version is not offered again for a tool turned off meanwhile", async () => {
    await connect();
    await rules([
      ["read", "allow"],
      ["write", "allow"],
    ]);
    await overtakenByTheOwner(() => rules([["read", "off"]]));
    expect(helper.waiting.map((s) => s.change)).toMatchObject([{ kind: "rules", rules: [{ tool: "write" }] }]);
    expect(helper.waiting[0]!.change).toHaveProperty("rules.length", 1);
  });

  it("a key refused for wrong-version is dropped when a newer key was entered meanwhile", async () => {
    await connect();
    await replaceKey("ch-key2");
    await overtakenByTheOwner(() => replaceKey("ch-key3"));
    expect(helper.waiting.map((s) => s.changeId)).toEqual(["ch-key3"]);
    expect(seen.filter((s) => s.changeId === "ch-key2")).toHaveLength(1);
  });

  it("an unblock refused for wrong-version is not offered again for a service blocked again meanwhile", async () => {
    await connect();
    await blocks([BLOCK]);
    await pump();
    await blocks([]);
    await overtakenByTheOwner(() => blocks([BLOCK]));
    expect([helper.blocks, waitingKinds()]).toEqual([[BLOCK], []]);
  });

  it.each(["under way", "waiting", "unknown", "applied"])(
    "a removal on the computer reported while a newer key is %s disconnects that key too",
    async (when) => {
      await connect();
      await helper.disconnect("alpha", "cn-a");
      await replaceKey("ch-key2");
      let sent: Delivered[] = [];
      if (when === "under way") sent = await fetchChanges();
      if (when === "waiting") await pump();
      if (when === "unknown") {
        await helper.handle((await fetchChanges())[0]!);
        await helper.approve("ch-key2");
        later(DAY_AND_MORE);
        await fetchChanges();
      }
      if (when === "applied") {
        await pump();
        await approveAll();
      }
      await report(when !== "unknown");
      expect((await listed())[0]).toMatchObject({ state: "disconnecting" });
      if (sent.length) await judge(sent);
      await disconnectArrives();
    },
  );

  const UNBLOCK = async () => {
    await connect();
    await blocks([BLOCK]);
    await pump();
    await blocks([]);
    return "blocks";
  };
  const ALLOW = async () => {
    await connect();
    await rules([["read", "allow"]]);
    return "rules";
  };
  const ENDS: Record<string, () => Promise<unknown>> = {
    "rejected on the computer": async () => {
      await pump();
      await ack(await helper.reject(helper.waiting[0]!.changeId));
    },
    "left unconfirmed until it expired": async () => {
      await pump();
      later(DAY_AND_MORE);
    },
    "not fetched again before it expired": async () => {
      await fetchChanges();
      later(DAY_AND_MORE);
    },
  };
  const KEY = async () => {
    await connect();
    await replaceKey("ch-key2");
    return "key";
  };
  const WIDENINGS = [
    ["a key", KEY],
    ["an unblock", UNBLOCK],
    ["an allow", ALLOW],
  ] as const;
  it.each(WIDENINGS.flatMap(([name, widen]) => Object.keys(ENDS).map((end) => [name, end, widen] as const)))(
    "%s %s is not sent again",
    async (_, end, widen) => {
      const kind = await widen();
      await ENDS[end]!();
      const before = sentOf(kind);
      await pump();
      later(10 * MINUTE);
      await report();
      await pump();
      expect([sentOf(kind), helper.waiting.length]).toEqual([before, 0]);
    },
  );

  it("asks for a rejected unblock once more when the blocks are saved again", async () => {
    await UNBLOCK();
    await pump();
    await ack(await helper.reject(helper.waiting[0]!.changeId));
    await pump();
    await blocks([]);
    await pump();
    expect(waitingKinds()).toEqual(["blocks"]);
  });

  it("does not ask for a rejected unblock again when the whole pack is saved with the same blocks", async () => {
    await UNBLOCK();
    await pump();
    await ack(await helper.reject(helper.waiting[0]!.changeId));
    await pump();
    const { pack } = await ok(owner, "GET", "/v1/pack");
    await ok(owner, "PUT", "/v1/pack", { pack }, await etag());
    await pump();
    expect(waitingKinds()).toEqual([]);
  });

  it.each([
    ["its status is behind that change", () => report()],
    [
      "it takes another change with that version",
      async () => {
        await rules([["write", "off"]]);
        await pump();
      },
    ],
  ])("stops counting a change the helper never handled once it expired and %s", async (_, learn) => {
    await connect();
    await rules([["read", "allow"]]);
    await fetchChanges();
    later(DAY_AND_MORE);
    await fetchChanges();
    expect((await listed())[0].waiting).toBe(true);
    await learn();
    expect((await listed())[0]).not.toHaveProperty("waiting");
  });

  it("keeps showing a refused Off until the tool is off", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    helper.listWolves(OTHER_WOLVES);
    await rules([["read", "off"]]);
    await pump();
    helper.listWolves(WOLVES);
    await rules([["write", "off"]]);
    await pump();
    expect((await listed())[0]).toMatchObject({ helperRefusal: "other-wolves", helperRefused: "rules" });
    await rules([["read", "off"]]);
    await pump();
    expect((await listed())[0]).not.toHaveProperty("helperRefusal");
  });

  it("still turns a tool off that was asked to Ask first while the Off had the wrong version", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    await rules([["read", "off"]]);
    const sent = await fetchChanges();
    const changed = { tool: "read", mode: "ask", hash: "sha256:fedcba9876543210" };
    const tool = { name: "read", hash: changed.hash, description: "d", hints: {}, schemaBytes: 2 };
    await ok(token, "PUT", "/v1/helper/catalogue", { user: "alpha", service: "cn-a", capturedAt: "2026-01-02T00:00:00.000Z", tools: [tool] });
    await ok(owner, "PUT", "/v1/wolves/w1/connections/cn-a/rules", { rules: [changed] });
    await otherChange();
    await judge(sent);
    await pump();
    expect([helper.rules("alpha", "cn-a"), waitingKinds()]).toEqual([[], ["rules"]]);
  });

  it("a disconnect asked while a key is under way arrives although that key had the wrong version", async () => {
    await connect();
    await replaceKey("ch-key2");
    const sent = await fetchChanges();
    await otherChange();
    await remove();
    await judge(sent);
    await disconnectArrives();
  });

  it("a widening lives 24 hours from when the owner asked, however late it is signed", async () => {
    await connect();
    await rules([["read", "allow"]]);
    later(23 * 60 * MINUTE);
    await fetchChanges();
    expect(seen.at(-1)!.expiresAt - seen.at(-1)!.issuedAt).toBeLessThanOrEqual(60 * MINUTE);
  });

  it("marks a tool and a block as pending until the helper has said what became of them", async () => {
    const pendingBlocks = async () => (await ok(owner, "GET", "/v1/wolves/w1/connections")).pendingBlocks;
    const pendingTools = async () => (await ok(owner, "GET", "/v1/wolves/w1/connections/cn-a")).tools.map((t: any) => t.pending ?? false);
    await connect();
    expect([await pendingTools(), await pendingBlocks()]).toEqual([[false, false], undefined]);
    await rules([["read", "allow"]]);
    await blocks([BLOCK]);
    expect([await pendingTools(), await pendingBlocks()]).toEqual([[true, false], { added: [BLOCK], removed: [] }]);
    await pump();
    expect([await pendingTools(), await pendingBlocks()]).toEqual([[true, false], undefined]);
    await approveAll();
    await blocks([]);
    await pump();
    expect(await pendingBlocks()).toEqual({ added: [], removed: [BLOCK] });
    await ack(await helper.reject(helper.waiting[0]!.changeId));
    expect([await pendingTools(), await pendingBlocks()]).toEqual([[false, false], { added: [], removed: [BLOCK], failed: true }]);
  });

  it("a helper that has not fetched yet shows the saved blocks as still to come", async () => {
    await blocks([BLOCK]);
    const { code } = createHelperStore(dir).mintCode("h1");
    await ok({}, "POST", "/v1/helper/enrol", { code, hostId: "h1", helperId: "helper-2", publicKey: helper.publicKey, wolves: WOLVES });
    expect((await ok(owner, "GET", "/v1/wolves/w1/connections")).pendingBlocks).toEqual({ added: [BLOCK], removed: [] });
  });

  it("a block the helper cannot take is shown as not in force and failed", async () => {
    const odd = { service: "https://tools.example.com." };
    await blocks([odd]);
    await pump();
    expect((await ok(owner, "GET", "/v1/wolves/w1/connections")).pendingBlocks).toEqual({ added: [odd], removed: [], failed: true });
  });

  it("a new block arrives although the answer to an earlier list was lost past its expiry", async () => {
    await connect();
    await blocks([BLOCK]);
    await helper.handle((await fetchChanges())[0]!);
    later(DAY_AND_MORE);
    await fetchChanges();
    const added = { service: "https://other.example.com" };
    await blocks([added]);
    await pump(false);
    expect(helper.blocks).toContainEqual(added);
  });

  it("blocks what still fits at once when old and new blocks are more than the helper takes", async () => {
    const named = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ service: `https://s${from + i}.example.com` }));
    const inForce = () => helper.blocks.map((b) => b.service).sort();
    const services = (list: { service: string }[]) => list.map((b) => b.service).sort();
    const pending = async () => (await ok(owner, "GET", "/v1/wolves/w1/connections")).pendingBlocks;
    await blocks(named(0, 198));
    await pump();
    const saved = named(5, 205);
    await blocks(saved);
    await pump();
    expect(inForce()).toEqual(services(named(0, 200)));
    expect(await pending()).toEqual({ added: named(200, 205), removed: named(0, 5) });
    expect(waitingKinds()).toEqual(["blocks"]);
    await approveAll();
    expect([inForce(), await pending()]).toEqual([services(saved), undefined]);
  });

  it.each(["ask", "allow"] as const)("turns a tool off although %s, asked before the Off went out, is rejected", async (mode) => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    await rules([["read", "off"]]);
    await rules([["read", mode]]);
    await pump();
    for (const w of helper.waiting) await ack(await helper.reject(w.changeId));
    await pump();
    expect([helper.rules("alpha", "cn-a"), await toolModes()]).toEqual([[], ["off", "off"]]);
  });

  it("keeps the notice of a refused Off when the helper is enrolled again", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    helper.listWolves(OTHER_WOLVES);
    await rules([["read", "off"]]);
    await pump();
    helper.listWolves(WOLVES);
    await sentTo(await enrolNext());
    expect((await listed())[0]).toMatchObject({ helperRefusal: "other-wolves", helperRefused: "rules" });
  });
  it("after enrolling again, blocks a new service at once beside a list whose fate is unknown", async () => {
    await connect();
    await blocks([BLOCK]);
    await helper.handle((await fetchChanges())[0]!);
    later(DAY_AND_MORE);
    await fetchChanges();
    const next = await enrolNext();
    const added = { service: "https://other.example.com" };
    await blocks([added]);
    expect(await sentTo(next)).toMatchObject([{ kind: "blocks", blocks: [BLOCK, added] }]);
  });

  it("keeps a mark from the earlier enrolment while the helper has answers to send, and no longer", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await fetchChanges();
    const next = await enrolNext();
    await sentTo(next);
    const tell = (unsent: object) =>
      ok(next, "PUT", "/v1/helper/status", {
        ...{ version: 0, waiting: [], localDisconnects: [], ...unsent },
        services: [{ user: "alpha", service: "cn-a" }],
      });
    later(DAY_AND_MORE * 40);
    await tell({ unsent: true });
    expect((await listed())[0].waiting).toBe(true);
    await tell({});
    expect((await listed())[0]).not.toHaveProperty("waiting");
  });

  it("asks for a key again although a mark for it came from the earlier enrolment", async () => {
    await connect();
    await replaceKey("ch-key2");
    await fetchChanges();
    const next = await enrolNext();
    await sentTo(next);
    await ok(next, "PUT", "/v1/helper/status", { version: 0, waiting: [], localDisconnects: [], services: [] });
    expect((await listed())[0]).toMatchObject({ state: "key_failed", failure: { message: expect.stringContaining("Enter the key again") } });
  });

  it("goes by the newest of two waiting keys for the code and for the state", async () => {
    await create();
    await pump();
    await replaceKey("ch-key2");
    await judge(await fetchChanges());
    const newest = helper.waiting.find((w) => w.changeId === "ch-key2")!.change as { sealedSha256: string };
    expect((await listed())[0].keyCode).toBe(keyCodeOf(newest.sealedSha256));
    await resend();
    expect((await listed())[0]).toMatchObject({ state: "waiting" });
    expect((await listed())[0]).not.toHaveProperty("helperRefusal");
  });

  it("keeps a key waiting when an older one is rejected before the newer one is sent", async () => {
    await create();
    await pump();
    await replaceKey("ch-key2");
    for (const w of helper.waiting) await ack(await helper.reject(w.changeId));
    expect((await listed())[0]).toMatchObject({ state: "waiting", keyPending: true });
    expect((await listed())[0]).not.toHaveProperty("helperRefusal");
  });

  it("keeps showing a refused change from Allow to Ask first", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    helper.listWolves(OTHER_WOLVES);
    await rules([["read", "ask"]]);
    await pump();
    helper.listWolves(WOLVES);
    await rules([["write", "off"]]);
    await pump();
    expect((await listed())[0]).toMatchObject({ helperRefusal: "other-wolves", helperRefused: "rules" });
  });

  it("keeps the rest of a confirmed Allow whose answer arrives after a newer one for a part of it waits", async () => {
    await connect();
    await rules([
      ["read", "allow"],
      ["write", "ask"],
    ]);
    await pump();
    const confirmed = await helper.approve(helper.waiting[0]!.changeId);
    await rules([["write", "allow"]]);
    await ack(await helper.handle((await fetchChanges())[0]!));
    await ack(confirmed);
    expect(await toolModes()).toEqual(["allow", "ask"]);
  });
  it("keeps the notice of a refused Off while Ask first is still on its way", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await approveAll();
    helper.listWolves(OTHER_WOLVES);
    await rules([["read", "off"]]);
    await pump();
    helper.listWolves(WOLVES);
    await rules([["read", "ask"]]);
    expect((await listed())[0].helperRefusal).toBe("other-wolves");
    await pump();
    expect((await listed())[0]).not.toHaveProperty("helperRefusal");
  });

  it("counts a confirmation that arrives late for the tools a later Off did not turn off", async () => {
    await connect();
    await rules([
      ["read", "allow"],
      ["write", "allow"],
    ]);
    await pump();
    await helper.approve(helper.waiting[0]!.changeId);
    await rules([["read", "off"]]);
    await judge(await fetchChanges());
    await resend();
    expect([helper.rules("alpha", "cn-a"), await toolModes()]).toEqual([[["write", "allow"]], ["off", "allow"]]);
  });

  it.each(["internal", "unsaved", "not-ready"])("takes %s as no answer: the same change goes out again", async (code) => {
    await connect();
    await rules([["read", "allow"]]);
    const sent = await fetchChanges();
    const changeId = seen.at(-1)!.changeId;
    await ok(token, "POST", "/v1/helper/ack", { changeId, version: helper.version, outcome: "refused", code });
    expect(await fetchChanges()).toEqual(sent);
  });

  it("one agent's unreadable file does not stop the line for another of the same user", async () => {
    await connect();
    mkdirSync(join(dir, "connections", "w4"), { recursive: true });
    writeFileSync(join(dir, "connections", "w4", "state.json"), "{");
    await rules([["read", "off"]]);
    await pump();
    await remove();
    await disconnectArrives();
  });

  it.each([
    ["was retired", async () => void (await ok(owner, "POST", "/v1/wolves/w1/retire", {}, await etag()))],
    [
      "no longer has the connection in its file",
      async () => {
        const file = join(dir, "connections", "w1", "state.json");
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), connections: [] }));
        await restart();
      },
    ],
  ])("disconnects the key of an agent that %s, although another agent's file cannot be read", async (_, take) => {
    await connect();
    await connect("w4", "alpha", "cn-w4");
    writeFileSync(join(dir, "connections", "w4", "state.json"), "{");
    await take();
    await pump();
    expect([helper.holds("alpha", "cn-a"), helper.holds("alpha", "cn-w4")]).toEqual([false, true]);
  });

  it("one agent's unreadable file does not stop another of the same user from adding a connection", async () => {
    await connect("w4", "alpha", "cn-w4");
    writeFileSync(join(dir, "connections", "w4", "state.json"), "{");
    await restart();
    expect((await create()).status).toBe(200);
    const taken = await create("w1", "alpha", "cn-w4");
    expect([taken.status, taken.body.error.message]).toEqual([409, expect.stringContaining("cannot be read")]);
    expect((await call(owner, "GET", "/v1/wolves/w4/connections")).status).not.toBe(200);
  });

  it("says for an agent moved to another computer that the old one may still hold the key", async () => {
    await connect();
    await ok(owner, "PATCH", "/v1/pack", { patch: { wolves: { w1: { machine: "h2" } } } }, await etag());
    expect((await listed())[0].protection.reasons).toContain("helper-may-still-hold-key");
  });

  const SAVES: [string, string[]][] = [
    ["the helper's record", ["helpers", "records", "helper-1.tmp"]],
    ["the connection", ["connections", "w1", "state.json.tmp"]],
  ];

  it.each(SAVES)("a key whose save of %s failed leaves no connection behind, and it can be added again", async (_, path) => {
    const blocker = join(dir, ...path);
    mkdirSync(blocker, { recursive: true });
    expect((await create()).status).not.toBe(200);
    expect(await listed()).toEqual([]);
    rmdirSync(blocker);
    expect(await fetchChanges()).toEqual([]);
    await connect();
    expect((await listed())[0]).toMatchObject({ state: "connected" });
  });

  it.each(SAVES)("a replaced key whose save of %s failed can be entered again, and leaves nothing behind", async (_, path) => {
    await connect();
    const blocker = join(dir, ...path);
    mkdirSync(blocker, { recursive: true });
    const failed = await call(owner, "PUT", "/v1/wolves/w1/connections/cn-a/key", await keyBody("ch-key2", "alpha", "cn-a"));
    expect(failed.status).not.toBe(200);
    rmdirSync(blocker);
    await replaceKey("ch-key2");
    await pump();
    expect(helper.waiting.map((s) => s.changeId)).toEqual(["ch-key2"]);
    await remove();
    await disconnectArrives();
    expect(waitingKinds()).toEqual([]);
  });

  it("drops the waiting rules of a key that moved, also when the answer is applied a second time after a crash", async () => {
    await connect();
    await rules([["read", "allow"]]);
    await pump();
    await replaceKey("ch-key2", "https://tools.example.com");
    await pump();
    const answer = await helper.approve("ch-key2");
    const record = join(dir, "helpers", "records", "helper-1");
    const before = readFileSync(record, "utf8");
    await ack(answer);
    writeFileSync(record, before);
    await ack(answer);
    expect((await listed())[0].waiting).toBeUndefined();
  });
});

describe("a move from the wolf to the helper", () => {
  const W1 = "/v1/wolves/w1";
  let wolf: Record<string, string>;
  let wolfFingerprint = "";

  beforeEach(async () => {
    wolf = await registerWolfOnHost(hub, owner, "w1", "h1");
    wolfFingerprint = (await ok(wolf, "PUT", `${W1}/connection-key`, { publicKey: "C".repeat(43) })).fingerprint;
  });

  const wolfAck = (changeId: string) => ok(wolf, "POST", `${W1}/connection-changes/${changeId}/ack`, { ok: true });
  const wolfChanges = async () => (await ok(wolf, "GET", `${W1}/connection-changes`)).changes as any[];
  const wolfCreate = (id: string, extra: object = {}) =>
    call(owner, "POST", `${W1}/connections`, {
      ...{ id, service: "other", name: id, url: URL_A, fingerprint: wolfFingerprint, changeId: `ch-${id}`, sealed: "v1.OLD" },
      ...extra,
    });
  async function wolfConnection(id = "cn-old") {
    expect((await wolfCreate(id)).status).toBe(200);
    await wolfAck(`ch-${id}`);
  }
  const move = async (extra: object = {}, from = "cn-old") =>
    call(owner, "POST", `${W1}/connections`, {
      ...{ id: "cn-a", service: "other", name: "cn-a", url: URL_A, keyHeader: "Authorization", runsOn: "helper", movedFrom: from },
      ...(await keyBody("ch-cn-a", "alpha", "cn-a", undefined, true)),
      ...extra,
    });
  const wolfDeletes = async () => wolfAck((await wolfChanges())[0].changeId);
  const shown = async () => Object.fromEntries((await listed()).map((c) => [c.id, c]));

  it("disconnects the old connection in the same save, ends its open calls and starts the new one as marked", async () => {
    await wolfConnection();
    const tool = { name: "write", hash: HASH, description: "d", hints: {}, schemaBytes: 2 };
    await ok(wolf, "PUT", `${W1}/connections/cn-old/catalogue`, { capturedAt: "2026-01-01T00:00:00.000Z", tools: [tool] });
    expect((await putRules([["write", "ask"]], "w1", "cn-old")).status).toBe(200);
    const action = {
      ...{ wolf: "w1", connectionId: "cn-old", service: "other" as const, origin: "https://tools.example.com", tool: "write" },
      ...{ definitionHash: HASH, credentialGeneration: "g1", argsJson: "{}", summary: "", emailGuests: false },
    };
    await ok(wolf, "POST", `${W1}/tool-asks`, { action, digest: definitionHash(toolAskDigestInput(action)) });

    expect((await move()).status).toBe(200);

    const now = await shown();
    expect(now["cn-old"]).toMatchObject({ state: "disconnecting" });
    expect(now["cn-a"]).toMatchObject({ state: "waiting", runsOn: "helper", movedFrom: "cn-old", readableByWolf: true });
    expect((await ok(wolf, "GET", `${W1}/tool-asks`)).asks[0]).toMatchObject({ state: "void" });
    await wolfDeletes();
    expect(Object.keys(await shown())).toEqual(["cn-a"]);
    expect((await shown())["cn-a"]).not.toHaveProperty("movedFrom");
  });

  it("refuses a move it cannot make, and leaves the old connection as it was", async () => {
    await wolfConnection();
    await connect("w1", "alpha", "cn-h");
    const signIn = { id: "cn-s", service: "other", name: "s", url: URL_A, auth: "oauth", changeId: "ch-s" };
    await ok(owner, "POST", `${W1}/connections`, signIn);
    const refused = [
      await move({ url: "https://tools.example.com/other" }),
      await move({ keyHeader: "x-api-key" }),
      await move({ privateOrigin: "https://tools.example.com" }),
      await move({}, "cn-none"),
      await move({}, "cn-h"),
      await move({}, "cn-s"),
      await move({ fingerprint: wolfFingerprint }),
      await move({ runsOn: undefined }),
      await move({}, "cn-a"),
    ];
    expect(refused.map((r) => r.status)).toEqual([409, 409, 409, 404, 409, 409, 409, 400, 400]);
    expect((await shown())["cn-old"]).toMatchObject({ state: "connected" });
    expect(await shown()).not.toHaveProperty("cn-a");
  });

  it("signs nothing for the new connection until the wolf has deleted its key, and takes access away meanwhile", async () => {
    await wolfConnection();
    await connect("w1", "alpha", "cn-b");
    await move();
    await remove("w1", "cn-b");
    await pump();
    expect([helper.holds("alpha", "cn-b"), sentOf("key"), helper.waiting.length]).toEqual([false, 1, 0]);
    await wolfDeletes();
    await pump();
    expect(helper.waiting.map((s) => s.change)).toMatchObject([{ kind: "key", service: "cn-a", movedFromWolf: true }]);
    await approveAll();
    expect((await shown())["cn-a"]).toMatchObject({ state: "connected", readableByWolf: true });
  });

  const retype = async (changeId: string, moved = true) =>
    call(owner, "PUT", `${W1}/connections/cn-a/key`, {
      ...(await keyBody(changeId, "alpha", "cn-a", undefined, moved)),
      ...(moved ? { movedFromWolf: true } : {}),
    });

  it("holds back a key typed again after the move expired, until the wolf has deleted its own", async () => {
    await wolfConnection();
    await move();
    later(DAY_AND_MORE);
    await pump();
    expect((await shown())["cn-a"]).toMatchObject({ state: "key_failed", helperRefusal: "expired", movedFrom: "cn-old" });
    expect((await retype("ch-again")).status).toBe(200);
    await pump();
    expect(sentOf("key")).toBe(0);
    await wolfDeletes();
    await pump();
    expect(helper.waiting.map((s) => s.changeId)).toEqual(["ch-again"]);
  });

  it("takes a key for a marked connection only with the mark, also after it was removed on the computer", async () => {
    await wolfConnection();
    await connect("w1", "alpha", "cn-b");
    await move();
    await wolfDeletes();
    await pump();
    await approveAll();
    await report();
    await helper.disconnect("alpha", "cn-a");
    await report();
    expect((await shown())["cn-a"]).toMatchObject({ state: "key_failed", readableByWolf: true });
    expect((await retype("ch-plain", false)).status).toBe(409);
    expect((await retype("ch-again")).status).toBe(200);
    await pump();
    expect(helper.waiting.map((s) => s.change)).toMatchObject([{ movedFromWolf: true }]);
    const unmarked = { ...(await keyBody("ch-b2", "alpha", "cn-b", undefined, true)), movedFromWolf: true };
    expect((await call(owner, "PUT", `${W1}/connections/cn-b/key`, unmarked)).status).toBe(409);
  });

  it("keeps the mark while the marked key has not reached the helper, whatever a status says", async () => {
    await wolfConnection();
    await move();
    await wolfDeletes();
    await pump();
    await ok(token, "PUT", "/v1/helper/status", {
      ...{ version: helper.version, waiting: [], localDisconnects: [] },
      services: [{ user: "alpha", service: "cn-a" }],
    });
    expect((await shown())["cn-a"]).toMatchObject({ state: "waiting", readableByWolf: true });
  });

  it("keeps holding the key back when the wolf could not delete its own", async () => {
    await wolfConnection();
    await move();
    const [{ changeId }] = await wolfChanges();
    await ok(wolf, "POST", `${W1}/connection-changes/${changeId}/ack`, { ok: false, reason: "store_failed" });
    await pump();
    expect([sentOf("key"), (await shown())["cn-a"].movedFrom]).toEqual([0, "cn-old"]);
  });

  it("still takes a moved connection's key only with the mark after the helper was set up again", async () => {
    await wolfConnection();
    await move();
    await wolfDeletes();
    await pump();
    await approveAll();
    await report();
    await sentTo(await enrolNext());
    expect([(await retype("ch-plain", false)).status, (await retype("ch-again")).status]).toEqual([409, 200]);
  });

  it("counts an unreadable file of the agent as still waiting for the wolf", async () => {
    await wolfConnection();
    await move();
    writeFileSync(join(dir, "connections", "w1", "state.json"), "{");
    await restart();
    await pump();
    expect(sentOf("key")).toBe(0);
  });

  it("does not count the connection being moved against the limit of 50", async () => {
    await wolfConnection();
    for (let i = 1; i < 50; i++) expect((await wolfCreate(`cn-${i}`)).status).toBe(200);
    expect((await wolfCreate("cn-over")).status).toBe(409);
    expect((await move()).status).toBe(200);
  });

  it("cancels the move when the new connection is disconnected, while the old one is still removed", async () => {
    await wolfConnection();
    await move();
    await remove();
    expect(await shown()).toMatchObject({ "cn-old": { state: "disconnecting" } });
    expect(await shown()).not.toHaveProperty("cn-a");
    expect((await move({ changeId: "ch-again" })).status).toBe(409);
    await wolfDeletes();
    await pump();
    expect([await listed(), sentOf("key")]).toEqual([[], 0]);
  });
});

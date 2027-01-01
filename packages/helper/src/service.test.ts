import { seal } from "@wolfpack/client/runtime";
import type { HelperCatalogueBody } from "@wolfpack/protocol/helper-link";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListTooLarge, type ServiceBackend, type ServiceTool } from "./backend.js";
import type { Config } from "./config.js";
import { type Caller, createService, type ServiceOptions } from "./service.js";
import { boundTo, initState, loadState, type State } from "./state.js";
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
const connection = { kind: "posthog", key: "k-secret", address: "https://a.example/mcp", header: "Authorization" };
const service = { service: "posthog", connection, rules: [{ tool: "read", mode: "allow" as const, definition: DEFINITION }] };
const alpha: Caller = { operator: false, user: "alpha" };
const beta: Caller = { operator: false, user: "beta" };
const operator: Caller = { operator: true };
const root: Caller = { root: true };
const call = { op: "call", service: "posthog", tool: "read", args: {} };
const failed = { ok: false, error: "service call failed" };

const tool: ServiceTool = { definition: DEFINITION, run: async () => "done" };
const works: ServiceBackend = { tool: async () => tool, list: async () => ({ tools: [], omitted: 0 }) };

let dir: string;
let lines: string[];
let unhandled: unknown[];
const onUnhandled = (reason: unknown) => void unhandled.push(reason);
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "wfh-svc-")), "state");
  lines = [];
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  vi.useRealTimers();
  process.off("unhandledRejection", onUnhandled);
  chmodSync(dir, 0o700);
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

const seeded: Partial<State> = {
  users: [
    { user: "alpha", wolves: ["w-1"], services: [service] },
    { user: "beta", wolves: ["w-2"], services: [service] },
  ],
};

async function helper(backend: ServiceBackend = works, patch: Partial<State> = {}, callTimeoutMs = 20, spare = true, more: Partial<ServiceOptions> = {}) {
  await initState(dir, "helper-1");
  const loaded = loadState(dir, "helper-1");
  if (!loaded.ok) throw new Error(loaded.reason);
  const state = JSON.parse(JSON.stringify({ ...loaded.state, ...seeded, ...patch })) as State;
  const log = (line: string) => void lines.push(line);
  return createService({ config, loaded: { ...loaded, state }, stateDir: dir, backend, log, callTimeoutMs, spare, reload: () => config, ...more });
}

function statement(version: number, change: object, changeId: string = randomUUID(), user: "alpha" | "beta" = "alpha") {
  const now = Date.now();
  const text = canonicalJson({
    format: 1,
    hostId: "host-1",
    helperId: "helper-1",
    user,
    wolves: user === "alpha" ? ["w-1"] : ["w-2"],
    version,
    changeId,
    deviceId: "dv-1",
    issuedAt: now,
    expiresAt: now + 600_000,
    change,
  });
  return { op: "apply", statement: text, signature: sign(null, signedBytes(text), hub.privateKey).toString("base64url") };
}
const offRule = { kind: "rules", service: "posthog", rules: [{ tool: "read", mode: "off" }] };
const allowRules = (...tools: string[]) => ({
  kind: "rules",
  service: "posthog",
  rules: tools.map((t) => ({ tool: t, mode: "allow", definition: DEFINITION })),
});
const disconnect = { kind: "disconnect", service: "posthog" };

async function keyStatement(handle: ReturnType<typeof createService>, version: number, changeId: string, address = connection.address, movedFromWolf?: true) {
  const { publicKey } = (await handle(operator, { op: "status" })) as unknown as { publicKey: string };
  const bound = { service: "posthog", serviceKind: "posthog", address, header: "Authorization", ...(movedFromWolf && { movedFromWolf }) };
  const context = helperKeySealContext({ ...bound, hostId: "host-1", user: "alpha", changeId });
  const sealed = await seal(publicKey, { ...context, key: "k-new-key", issuedAt: Date.now() });
  const change = { kind: "key", sealedSha256: createHash("sha256").update(sealed).digest("hex"), ...bound };
  return { ...statement(version, change, changeId), sealed };
}

function stored() {
  const loaded = loadState(dir, "helper-1");
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.state;
}
const waiting = () => stored().waiting.map((w) => (JSON.parse(w.statement) as { changeId: string }).changeId);

function held() {
  const open: (() => void)[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const backend: ServiceBackend = {
    tool: (...a: unknown[]) => {
      signals.push(a[2] as AbortSignal | undefined);
      return new Promise((resolve) => open.push(() => resolve(tool)));
    },
  };
  return { backend, open, signals, release: () => open.splice(0).forEach((r) => r()) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

it("tells the operator its status without any key", async () => {
  const handle = await helper();
  const reply = await handle(operator, { op: "status" });
  expect(reply).toMatchObject({ ok: true, ready: true, version: 0 });
  expect(JSON.stringify(reply)).not.toContain("k-secret");
});

describe("a full outcome record", () => {
  it("takes no further widening and every narrowing, and drops nothing the hub has not had", async () => {
    const unsent = Array.from({ length: 256 }, (_, i) => ({ changeId: `c${i}`, outcome: "applied" as const, expiresAt: 0, sent: false }));
    const handle = await helper(works, { outcomes: unsent });
    expect(await handle(operator, statement(1, allowRules("write")))).toEqual({ ok: false, error: "too many waiting changes" });
    expect(await handle(operator, statement(1, disconnect))).toEqual({ ok: true, version: 1 });
    const kept = await handle.outbox();
    expect([kept.length, kept[0]!.changeId]).toEqual([257, "c0"]);
  });
});

describe("a call", () => {
  it("fails when run throws at once, and its deadline then leaves nothing unhandled", async () => {
    const throwing: ServiceBackend = {
      tool: async () => ({
        definition: DEFINITION,
        run: () => {
          throw new Error("boom");
        },
      }),
    };
    const handle = await helper(throwing);
    expect(await handle(alpha, call)).toEqual({ ...failed, unsure: true });
    await settle();
    expect(unhandled).toEqual([]);
  });

  it("fails at its deadline when the lookup hangs, and aborts it", async () => {
    const { backend, signals } = held();
    const handle = await helper(backend);
    expect(await handle(alpha, call)).toEqual(failed);
    expect(signals[0]?.aborted).toBe(true);
  }, 2000);

  it("is refused as busy over 8 unsettled ones per user, even after they timed out, without touching another user", async () => {
    const open: (() => void)[] = [];
    let hang = true;
    const run = () => (hang ? new Promise((resolve) => open.push(() => resolve("done"))) : Promise.resolve("done"));
    const handle = await helper({ ...works, tool: async () => ({ definition: DEFINITION, run }) });
    const first = Array.from({ length: 8 }, () => handle(alpha, call));
    expect(await Promise.all(first)).toEqual(first.map(() => ({ ...failed, unsure: true })));
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "busy" });
    const other = handle(beta, call);
    await vi.waitFor(() => expect(open).toHaveLength(9));
    open.splice(0).forEach((done) => done());
    await other;
    await settle();
    hang = false;
    expect(await handle(alpha, call)).toEqual({ ok: true, result: "done" });
  }, 2000);

  it("never takes every place for one user's calls when others have wolves too", async () => {
    const wolves = Array.from({ length: 12 }, (_, i) => ({ user: `u${i}`, wolfIds: [`w-${i}`] }));
    const users = wolves.map(({ user, wolfIds }) => ({ user, wolves: wolfIds, services: [service] }));
    let asked = 0;
    const hangs: ServiceBackend = { ...works, tool: async () => ({ definition: DEFINITION, run: () => (asked++, new Promise(() => {})) }) };
    const handle = await helper(hangs, { users }, 5000, true, { config: { ...config, wolves } });
    const from = (i: number) => handle({ operator: false, user: `u${i}` }, call);
    const busy = { ok: false, error: "busy" };
    for (let i = 0; i < 5; i++) void from(0);
    expect(await from(0)).toEqual(busy);
    for (let i = 1; i < 12; i++) void from(i);
    await vi.waitFor(() => expect(asked).toBe(16));
    expect(await from(1)).toEqual(busy);
  }, 2000);

  it("survives another user's change made during the lookup, but not one to its own permission", async () => {
    const { backend, open, release } = held();
    const handle = await helper(backend, {}, 5000);
    const during = async (change: object, version: number) => {
      const reply = handle(beta, call);
      await vi.waitFor(() => expect(open).toHaveLength(1));
      expect(await handle(operator, statement(version, change))).toMatchObject({ ok: true });
      release();
      return reply;
    };
    expect(await during(offRule, 1)).toEqual({ ok: true, result: "done" });
    expect(await during({ kind: "blocks", blocks: [{ service: "posthog" }] }, 2)).toEqual({ ok: false, error: "blocked" });
  });

  it.each<[string, "off" | "ask"]>([
    ["off", "off"],
    ["needs approval", "ask"],
  ])("does not run when its own rules change during the lookup: %s", async (error, mode) => {
    let ran = false;
    const open: (() => void)[] = [];
    const run = async () => void (ran = true);
    const handle = await helper({ tool: () => new Promise((resolve) => open.push(() => resolve({ definition: DEFINITION, run }))) }, {}, 5000);
    const reply = handle(alpha, call);
    await vi.waitFor(() => expect(open).toHaveLength(1));
    const rules = [mode === "off" ? { tool: "read", mode } : { tool: "read", mode, definition: DEFINITION }];
    expect(await handle(operator, statement(1, { kind: "rules", service: "posthog", rules }))).toMatchObject({ ok: true });
    open[0]!();
    expect(await reply).toEqual({ ok: false, error });
    expect(ran).toBe(false);
  });

  it("is blocked by a block on the connection's kind, whatever its service id", async () => {
    const own = { service: "ph-work", connection, rules: service.rules };
    const handle = await helper(works, { users: [{ user: "alpha", wolves: ["w-1"], services: [own] }], blocks: [{ service: "posthog" }] });
    expect(await handle(alpha, { ...call, service: "ph-work" })).toEqual({ ok: false, error: "blocked" });
  });
});

describe("a user whose wolves changed", () => {
  const stale = { users: [{ user: "alpha", wolves: ["w-1", "w-3"], services: [service] }] };
  const gone = { ok: false, error: "wolves on this user changed" };

  it("shows nothing usable until a signed change, which clears the user's services first", async () => {
    const handle = await helper(works, stale);
    expect(await handle(alpha, call)).toEqual(gone);
    expect(await handle(alpha, { op: "list" })).toEqual(gone);
    expect(await handle(operator, statement(1, offRule))).toEqual({ ok: false, error: "not connected" });
    expect(await handle(operator, statement(1, { kind: "disconnect", service: "other" }))).toEqual({ ok: true, version: 1 });
    expect(await handle(alpha, { op: "list" })).toEqual({ ok: true, services: [] });
  });
});

describe("a change", () => {
  it("wins only once when two arrive with the same version", async () => {
    const handle = await helper();
    const replies = await Promise.all([handle(operator, statement(1, offRule)), handle(operator, statement(1, offRule))]);
    expect(replies).toEqual([
      { ok: true, version: 1 },
      { ok: false, error: "wrong version" },
    ]);
  });

  it("that cannot be saved leaves everything refused", async () => {
    const handle = await helper();
    chmodSync(dir, 0o500);
    const unsaved = { ok: false, error: "state could not be saved" };
    expect(await handle(operator, statement(1, offRule))).toEqual(unsaved);
    chmodSync(dir, 0o700);
    expect(await handle(alpha, call)).toEqual(unsaved);
    expect(await handle(alpha, { op: "list" })).toEqual(unsaved);
    expect(await handle(operator, statement(1, offRule))).toEqual(unsaved);
  });
});

describe("a change that widens", () => {
  const asking = { ...service, rules: [...service.rules, { tool: "write", mode: "ask" as const, definition: DEFINITION }] };
  const before: Partial<State> = { users: [{ user: "alpha", wolves: ["w-1"], services: [asking] }], blocks: [{ service: "other" }] };

  it("alters nothing in effect, and waits with its key still sealed", async () => {
    const used: string[] = [];
    const handle = await helper({ tool: async (c) => (used.push(`${c.address} ${c.key}`), tool) }, before);
    const listed = await handle(alpha, { op: "list" });
    const key = await keyStatement(handle, 1, "ch-key", "https://b.example/mcp");
    expect(await handle(operator, key)).toEqual({ ok: true, version: 1, waiting: true });
    expect(await handle(operator, statement(2, allowRules("write")))).toEqual({ ok: true, version: 2, waiting: true });
    expect(await handle(operator, statement(3, { kind: "blocks", blocks: [] }))).toEqual({ ok: true, version: 3, waiting: true });
    expect(await handle(alpha, { op: "list" })).toEqual(listed);
    expect(await handle(alpha, call)).toMatchObject({ ok: true });
    expect(used).toEqual(["https://a.example/mcp k-secret"]);
    expect(stored()).toMatchObject({ users: before.users, blocks: before.blocks });
    expect(stored().waiting[0]!.sealed).toBe(key.sealed);
    expect(JSON.stringify(stored().waiting)).not.toContain("k-new-key");
    expect(lines.join("")).not.toContain(key.sealed);
  });

  it("is refused when sent again while it waits", async () => {
    const handle = await helper(works, before);
    const change = statement(1, allowRules("write"));
    await handle(operator, change);
    expect(await handle(operator, change)).toEqual({ ok: false, error: "change already used" });
  });

  it("takes the place of a waiting one for the same key or the same tool", async () => {
    const handle = await helper(works, before);
    await handle(operator, await keyStatement(handle, 1, "key-1"));
    await handle(operator, statement(2, allowRules("write", "a"), "rules-1"));
    await handle(operator, statement(3, allowRules("b"), "rules-2"));
    await handle(operator, await keyStatement(handle, 4, "key-2"));
    await handle(operator, statement(5, allowRules("a"), "rules-3"));
    expect(waiting()).toEqual(["rules-2", "key-2", "rules-3"]);
  });

  const both: Partial<State> = { ...before, users: [...before.users!, { user: "beta", wolves: ["w-2"], services: [asking] }] };

  it("takes the place of a waiting blocks list, but of nothing of another user", async () => {
    const handle = await helper(works, both);
    await handle(operator, statement(1, allowRules("write"), "of-beta", "beta"));
    await handle(operator, statement(2, { kind: "blocks", blocks: [] }, "blocks-1"));
    await handle(operator, statement(3, allowRules("write"), "of-alpha"));
    await handle(operator, statement(4, { kind: "blocks", blocks: [{ service: "more" }] }, "blocks-2"));
    expect(waiting()).toEqual(["of-beta", "of-alpha", "blocks-2"]);
  });

  it("stays when another user's service of the same name is disconnected", async () => {
    const handle = await helper(works, both);
    await handle(operator, statement(1, allowRules("write"), "of-beta", "beta"));
    expect(await handle(operator, statement(2, disconnect))).toEqual({ ok: true, version: 2 });
    expect(waiting()).toEqual(["of-beta"]);
  });

  it("is refused while no spare file can be made, using up nothing, and accepted once one can", async () => {
    const handle = await helper(works, before, 20, false);
    rmSync(join(dir, "state.spare"));
    chmodSync(dir, 0o500);
    const change = statement(1, allowRules("write"));
    expect(await handle(operator, change)).toEqual({ ok: false, error: "no spare file for the next change" });
    chmodSync(dir, 0o700);
    expect(await handle(operator, change)).toEqual({ ok: true, version: 1, waiting: true });
  });

  it("lets a disconnect through without a spare file, and it stays after a restart", async () => {
    const handle = await helper(works, before, 20, false);
    rmSync(join(dir, "state.spare"));
    expect(await handle(operator, statement(1, disconnect))).toEqual({ ok: true, version: 1 });
    const loaded = loadState(dir, "helper-1");
    if (!loaded.ok) throw new Error(loaded.reason);
    const restarted = createService({ config, loaded, stateDir: dir, backend: works, log: () => {} });
    expect(await restarted(alpha, { op: "list" })).toEqual({ ok: true, services: [] });
  });

  it("is refused past 16 waiting, which uses up nothing and stops no disconnect", async () => {
    const handle = await helper(works, before);
    for (let i = 1; i <= 16; i++) await handle(operator, statement(i, allowRules(`t${i}`)));
    expect(await handle(operator, statement(17, allowRules("t17")))).toEqual({ ok: false, error: "too many waiting changes" });
    expect(await handle(operator, statement(17, disconnect))).toEqual({ ok: true, version: 17 });
    expect(await handle(alpha, { op: "list" })).toEqual({ ok: true, services: [] });
    expect(waiting()).toEqual([]);
  });

  it("is refused once the waiting ones would pass 4 MiB together", async () => {
    const handle = await helper(works, before);
    const large = (n: number) => allowRules(...Array.from({ length: 1000 }, (_, i) => `${n}-${String(i).padStart(4, "0")}${"\ud800".repeat(120)}`));
    for (let n = 1; n <= 4; n++) expect(await handle(operator, statement(n, large(n)))).toMatchObject({ ok: true, waiting: true });
    expect(await handle(operator, statement(5, large(5)))).toEqual({ ok: false, error: "too many waiting changes" });
  });

  it.each<[string, object]>([
    ["a disconnect", disconnect],
    ["tighter rules", offRule],
  ])("is dropped, key and all, by %s of its service", async (_name, narrowing) => {
    const handle = await helper(works, before);
    await handle(operator, await keyStatement(handle, 1, "ch-key"));
    await handle(operator, statement(2, allowRules("write")));
    await handle(operator, statement(3, { kind: "blocks", blocks: [] }, "ch-blocks"));
    expect(await handle(operator, statement(4, narrowing))).toEqual({ ok: true, version: 4 });
    expect(waiting()).toEqual(["ch-blocks"]);
  });

  it("drops waiting blocks, and nothing else, once another blocks list applies", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, allowRules("write"), "ch-rules"));
    await handle(operator, statement(2, { kind: "blocks", blocks: [] }));
    await handle(operator, statement(3, { kind: "blocks", blocks: [{ service: "other" }, { service: "more" }] }));
    expect(waiting()).toEqual(["ch-rules"]);
  });

  it("is gone at the next save once it expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper(works, before);
    await handle(operator, statement(1, allowRules("write")));
    vi.setSystemTime(Date.now() + 600_000);
    await handle(operator, statement(2, { kind: "disconnect", service: "other" }));
    expect(waiting()).toEqual([]);
  });
});

type Listed = { stateHash: string; changes: { changeId: string; statement: string; sha256: string }[] };
const listed = async (handle: ReturnType<typeof createService>) => (await handle(root, { op: "list" })) as unknown as Listed;

async function approval(handle: ReturnType<typeof createService>, changeId: string) {
  const { stateHash, changes } = await listed(handle);
  const sha256 = changes.find((c) => c.changeId === changeId)?.sha256 ?? "0".repeat(64);
  return { op: "approve", changeId, sha256, stateHash, inWolfFiles: false };
}

describe("confirming on the computer", () => {
  const asking = { ...service, rules: [...service.rules, { tool: "write", mode: "ask" as const, definition: DEFINITION }] };
  const before: Partial<State> = { users: [{ user: "alpha", wolves: ["w-1"], services: [asking] }], blocks: [{ service: "other" }] };
  const write = allowRules("write");
  const none = { ok: false, error: "no waiting change with that ID" };

  it("names every user it serves, not only the change's", async () => {
    const handle = await helper(works, before);
    expect(await handle(root, { op: "list" })).toMatchObject({ users: ["alpha", "beta"] });
  });

  it("lists each waiting change with its text and what is in effect now, without any key", async () => {
    const handle = await helper(works, { ...before, blocks: [{ service: "posthog", tool: "write" }] });
    const key = await keyStatement(handle, 1, "ch-key");
    await handle(operator, key);
    await handle(operator, statement(2, write, "ch-write"));
    const reply = await listed(handle);
    expect(reply).toMatchObject({
      ok: true,
      stateHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      blocks: [{ service: "posthog", tool: "write" }],
      changes: [
        {
          changeId: "ch-key",
          statement: key.statement,
          sha256: createHash("sha256").update(key.statement).digest("hex"),
          connection: { kind: "posthog", address: "https://a.example/mcp", header: "Authorization" },
          tools: [
            { tool: "read", mode: "allow", blocked: false },
            { tool: "write", mode: "ask", blocked: true },
          ],
        },
        { changeId: "ch-write" },
      ],
    });
    expect(JSON.stringify(reply)).not.toContain("k-secret");
    expect(JSON.stringify(reply)).not.toContain(key.sealed);
  });

  it("puts a waiting key into effect once, usable at once, without moving the version", async () => {
    const used: string[] = [];
    const handle = await helper({ tool: async (c) => (used.push(c.key), tool) }, before);
    await handle(operator, await keyStatement(handle, 1, "ch-key"));
    const asked = await approval(handle, "ch-key");
    expect(await handle(root, asked)).toEqual({ ok: true, marked: false });
    expect(await handle(alpha, call)).toMatchObject({ ok: true });
    expect(used).toEqual(["k-new-key"]);
    expect(stored()).toMatchObject({ version: 1, used: ["ch-key"], waiting: [] });
    expect(await handle(root, asked)).toEqual(none);
    expect(lines.join("")).not.toContain("k-new-key");
  });

  it("tells the computer and the hub which keys the wolf could read, never the key or its hash", async () => {
    const handle = await helper(works, before);
    await handle(operator, await keyStatement(handle, 1, "ch-key"));
    expect(await listed(handle)).toMatchObject({ changes: [{ changeId: "ch-key", marked: false }], marked: [] });
    const { inWolfFiles: _, ...unanswered } = await approval(handle, "ch-key");
    expect(await handle(root, unanswered)).toEqual({ ok: false, error: "say whether the key was in the wolf's files" });
    expect(await handle(root, { ...unanswered, inWolfFiles: true })).toEqual({ ok: true, marked: true });
    await handle(operator, await keyStatement(handle, 2, "ch-again"));
    const list = await listed(handle);
    expect(list).toMatchObject({ changes: [{ changeId: "ch-again", marked: true }] });
    const marked = [{ user: "alpha", service: "posthog", address: "https://a.example/mcp" }];
    expect(list).toMatchObject({ marked: [{ ...marked[0], alsoUsedBy: [{ user: "alpha", service: "posthog", changeId: "ch-again" }] }] });
    expect(handle.report()!.services).toEqual([{ user: "alpha", service: "posthog", readableByWolf: true }]);
    const hash = createHash("sha256").update("k-new-key").digest("hex");
    for (const said of [JSON.stringify(list), JSON.stringify(handle.report()), lines.join("")]) {
      expect(said).not.toContain("k-new-key");
      expect(said).not.toContain(hash);
    }

    const saved = loadState(dir, "helper-1");
    if (!saved.ok) throw new Error(saved.reason);
    const restarted = createService({ config, loaded: saved, stateDir: dir, backend: works, log: () => {} });
    expect(restarted.report()!.services).toEqual([{ user: "alpha", service: "posthog", readableByWolf: true }]);

    const { stateHash } = list as unknown as { stateHash: string };
    const replaced = { op: "replaced", user: "alpha", service: "posthog", stateHash };
    for (const caller of [alpha, operator]) expect(await handle(caller, replaced)).toEqual({ ok: false, error: "bad request" });
    expect(await handle(root, replaced)).toEqual({ ok: true });
    expect(handle.report()!.services).toEqual([{ user: "alpha", service: "posthog" }]);
    expect(await handle(alpha, call)).toMatchObject({ ok: true });
  });

  it.each<[string, number, Partial<State>, string]>([
    ["of the wrong version", 9, {}, "wrong version"],
    [
      "refused as too much is waiting",
      1,
      { outcomes: Array.from({ length: 256 }, (_, i) => ({ changeId: `c${i}`, outcome: "applied" as const, expiresAt: 0, sent: false })) },
      "too many waiting changes",
    ],
  ])("still knows after a restart a moved key from a change %s", async (_name, version, patch, error) => {
    const handle = await helper(works, { ...before, ...patch });
    expect(await handle(operator, await keyStatement(handle, version, "ch-moved", connection.address, true))).toEqual({ ok: false, error });
    const loaded = loadState(dir, "helper-1");
    if (!loaded.ok) throw new Error(loaded.reason);
    delete loaded.state.outcomes;
    const restarted = createService({ config, loaded, stateDir: dir, backend: works, log: () => {}, reload: () => config });
    await restarted(operator, await keyStatement(restarted, 1, "ch-plain"));
    expect(await listed(restarted)).toMatchObject({ changes: [{ changeId: "ch-plain", marked: true }] });
  });

  it("names, for a blocks change, every user's tools that it releases, with their mode", async () => {
    const off = { tool: "gone", mode: "off" as const };
    const rules = [...asking.rules, off];
    const users = [
      { user: "alpha", wolves: ["w-1"], services: [{ ...service, rules }] },
      { user: "beta", wolves: ["w-2"], services: [{ ...service, service: "ph-work", rules }] },
    ];
    const handle = await helper(works, { users, blocks: [{ service: "posthog" }, { service: "other" }] });
    await handle(operator, statement(1, { kind: "blocks", blocks: [{ service: "posthog", tool: "read" }] }, "ch"));
    const reply = await listed(handle);
    expect(reply).toMatchObject({
      changes: [
        {
          released: [
            { user: "alpha", service: "posthog", tool: "write", mode: "ask" },
            { user: "beta", service: "ph-work", tool: "write", mode: "ask" },
          ],
        },
      ],
    });
    expect(JSON.stringify(reply)).not.toContain("k-secret");
  });

  it("puts a waiting blocks list into effect", async () => {
    const handle = await helper(works, { ...before, blocks: [{ service: "posthog" }] });
    await handle(operator, statement(1, { kind: "blocks", blocks: [] }, "ch"));
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "blocked" });
    expect(await handle(root, await approval(handle, "ch"))).toEqual({ ok: true });
    expect(await handle(alpha, call)).toMatchObject({ ok: true });
  });

  it("refuses a change accepted under other settings", async () => {
    const { statement: text, signature } = statement(1, write, "ch");
    const handle = await helper(works, { ...before, boundTo: "0".repeat(64), waiting: [{ statement: text, signature }] });
    expect(await handle(root, await approval(handle, "ch"))).toEqual({ ok: false, error: "accepted under other settings" });
  });

  it("refuses a stored sealed key that was swapped", async () => {
    const first = await helper(works, before);
    await first(operator, await keyStatement(first, 1, "ch-key"));
    const other = await keyStatement(first, 2, "ch-key");
    const loaded = loadState(dir, "helper-1");
    if (!loaded.ok) throw new Error(loaded.reason);
    loaded.state.waiting[0]!.sealed = other.sealed;
    const handle = createService({ config, loaded, stateDir: dir, backend: works, log: () => {}, reload: () => config });
    expect(await handle(root, await approval(handle, "ch-key"))).toEqual({ ok: false, error: "sealed key does not match" });
  });

  it.each<[string, object, string]>([
    ["an unknown ID", { changeId: "ch-none" }, "no waiting change with that ID"],
    ["another statement's hash", { sha256: "0".repeat(64) }, "statement does not match"],
    ["a hash of another state", { stateHash: "0".repeat(64) }, "state changed, start again"],
  ])("refuses %s", async (_name, wrong, error) => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    expect(await handle(root, { ...(await approval(handle, "ch")), ...wrong })).toEqual({ ok: false, error });
    expect(stored()).toMatchObject({ users: before.users });
    expect(waiting()).toEqual(["ch"]);
  });

  it("refuses what was listed before another change came in", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const asked = await approval(handle, "ch");
    await handle(operator, statement(2, { kind: "disconnect", service: "other" }));
    expect(await handle(root, asked)).toEqual({ ok: false, error: "state changed, start again" });
  });

  const unreadable = () => {
    throw new Error("unreadable");
  };
  it.each<[string, () => Config]>([
    ["the wolves list changed", () => ({ ...config, wolves: [{ user: "alpha", wolfIds: ["w-1", "w-3"] }] })],
    ["the hub key changed", () => ({ ...config, hubKey: generateKeyPairSync("ed25519").publicKey })],
    ["the config cannot be read", unreadable],
  ])("refuses when, on disk, %s", async (_name, reload) => {
    const handle = await helper(works, before, 20, true, { reload });
    await handle(operator, statement(1, write, "ch"));
    const refusal = { ok: false, error: "the config changed or cannot be read, restart the helper" };
    expect(await handle(root, await approval(handle, "ch"))).toEqual(refusal);
    expect(stored()).toMatchObject({ users: before.users });
  });

  it("refuses a change that expired while it was on screen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const asked = await approval(handle, "ch");
    vi.setSystemTime(Date.now() + 600_000);
    expect(await handle(root, asked)).toEqual({ ok: false, error: "expired" });
    expect(await listed(handle)).toMatchObject({ changes: [] });
  });

  it("checks the signature of what was stored again", async () => {
    const { statement: text } = statement(1, write, "ch");
    const handle = await helper(works, { ...before, boundTo: boundTo(config), waiting: [{ statement: text, signature: "AAAA" }] });
    expect(await handle(root, await approval(handle, "ch"))).toEqual({ ok: false, error: "bad signature" });
  });

  it("tells a call that looked its tool up under the old key to try again", async () => {
    const { backend, open, release } = held();
    const handle = await helper(backend, before, 5000);
    await handle(operator, await keyStatement(handle, 1, "ch-key"));
    const reply = handle(alpha, call);
    await vi.waitFor(() => expect(open).toHaveLength(1));
    expect(await handle(root, await approval(handle, "ch-key"))).toEqual({ ok: true, marked: false });
    release();
    expect(await reply).toEqual({ ok: false, error: "rules changed, try again" });
  });

  it("is refused while no spare file can be made", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const loaded = loadState(dir, "helper-1");
    if (!loaded.ok) throw new Error(loaded.reason);
    const restarted = createService({ config, loaded, stateDir: dir, backend: works, log: () => {}, spare: false, reload: () => config });
    const asked = await approval(restarted, "ch");
    rmSync(join(dir, "state.spare"));
    chmodSync(dir, 0o500);
    expect(await restarted(root, asked)).toEqual({ ok: false, error: "no spare file for the next change" });
  });

  it("that cannot be saved leaves everything refused", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const asked = await approval(handle, "ch");
    chmodSync(dir, 0o500);
    const unsaved = { ok: false, error: "state could not be saved" };
    expect(await handle(root, asked)).toEqual(unsaved);
    chmodSync(dir, 0o700);
    expect(await handle(alpha, call)).toEqual(unsaved);
    expect(await handle(root, { op: "list" })).toEqual(unsaved);
  });

  it("reports a disconnect that cannot be saved, and then refuses everything", async () => {
    const handle = await helper(works, before);
    chmodSync(dir, 0o500);
    const unsaved = { ok: false, error: "state could not be saved" };
    expect(await handle(root, { op: "disconnect", user: "alpha", service: "posthog" })).toEqual(unsaved);
    chmodSync(dir, 0o700);
    expect(await handle(alpha, call)).toEqual(unsaved);
    expect(await handle(root, { op: "list" })).toEqual(unsaved);
  });

  it("is named administrator in the log", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const asked = await approval(handle, "ch");
    lines.length = 0;
    await handle(root, asked);
    await handle(root, { op: "reject", changeId: "ch" });
    await handle(root, { op: "disconnect", user: "alpha", service: "posthog" });
    await handle(root, { op: "nonsense" });
    expect(lines.map((line) => (JSON.parse(line) as { user: string }).user)).toEqual(Array(4).fill("(administrator)"));
  });

  it("is for the root channel only, which takes nothing else", async () => {
    const handle = await helper(works, before);
    await handle(operator, statement(1, write, "ch"));
    const asked = await approval(handle, "ch");
    const ops = [asked, { op: "reject", changeId: "ch" }, { op: "disconnect", user: "alpha", service: "posthog" }];
    for (const caller of [alpha, operator]) for (const op of ops) expect(await handle(caller, op)).toEqual({ ok: false, error: "bad request" });
    expect(await handle(operator, { op: "list" })).toEqual({ ok: false, error: "not allowed on this socket" });
    for (const op of [call, { op: "status" }, statement(2, offRule)]) expect(await handle(root, op)).toEqual({ ok: false, error: "bad request" });
    expect(waiting()).toEqual(["ch"]);
  });

  it("can be thrown away, which gives nothing and makes room", async () => {
    const handle = await helper(works, before);
    for (let i = 1; i <= 16; i++) await handle(operator, statement(i, allowRules(`t${i}`), `ch-${i}`));
    expect(await handle(root, { op: "reject", changeId: "ch-1" })).toEqual({ ok: true });
    expect(await handle(root, { op: "reject", changeId: "ch-1" })).toEqual(none);
    expect(stored()).toMatchObject({ users: before.users, version: 16 });
    expect(await handle(operator, statement(17, allowRules("t17")))).toMatchObject({ ok: true, waiting: true });
    expect(await handle(operator, { op: "status" })).toMatchObject({ waiting: 16 });
  });

  it("disconnects one user's service after the wolves list changed, and records it without moving the version", async () => {
    const stale = {
      users: [
        { user: "alpha", wolves: ["w-1", "w-3"], services: [service] },
        { user: "beta", wolves: ["w-2"], services: [service] },
      ],
    };
    const handle = await helper(works, stale);
    const disconnectAlpha = { op: "disconnect", user: "alpha", service: "posthog" };
    await handle(operator, await keyStatement(handle, 1, "of-alpha"));
    await handle(operator, statement(2, allowRules("new"), "of-beta", "beta"));
    expect(await handle(root, disconnectAlpha)).toEqual({ ok: true });
    expect(stored()).toMatchObject({
      version: 2,
      users: [
        { user: "alpha", services: [] },
        { user: "beta", services: [service] },
      ],
    });
    expect(waiting()).toEqual(["of-beta"]);
    expect(await handle(operator, { op: "status" })).toMatchObject({
      waiting: 1,
      localDisconnects: [{ user: "alpha", service: "posthog", at: expect.any(Number) }],
    });
    expect(await handle(root, disconnectAlpha)).toEqual({ ok: false, error: "not connected" });
  });

  it("keeps the 64 newest local disconnects", async () => {
    const localDisconnects = Array.from({ length: 64 }, (_, i) => ({ user: "alpha", service: `s${i}`, at: i }));
    const handle = await helper(works, { ...before, localDisconnects });
    await handle(root, { op: "disconnect", user: "alpha", service: "posthog" });
    const kept = stored().localDisconnects.map((d) => d.service);
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([64, "s1", "posthog"]);
  });
});

describe("the log", () => {
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);

  it("names who, what and why, and the change only once its signature holds", async () => {
    const handle = await helper();
    const applied = statement(1, offRule);
    await handle(operator, applied);
    await handle(operator, { ...statement(2, offRule), signature: "AAAA" });
    await handle(beta, call);
    await handle(beta, { op: "apply", statement: "x", signature: "y" });
    expect(entries()).toEqual([
      expect.objectContaining({ user: "(operator)", op: "apply", outcome: "ok", change: "rules", version: 1, target: "alpha", service: "posthog" }),
      { user: "(operator)", op: "apply", outcome: "refused", reason: "bad signature" },
      expect.objectContaining({ user: "beta", op: "call", outcome: "started" }),
      expect.objectContaining({ user: "beta", op: "call", outcome: "ok", reason: null, service: "posthog", tool: "read" }),
      { user: "beta", op: "apply", outcome: "refused", reason: "not allowed on this socket" },
    ]);
    expect(entries()[0]).toHaveProperty("changeId", JSON.parse(applied.statement).changeId);
  });

  it("takes 20 refusals a minute from one user, then counts them, and never drops the operator's", async () => {
    vi.useFakeTimers();
    const handle = await helper();
    for (let i = 0; i < 25; i++) await handle(alpha, { ...call, tool: "unknown" });
    for (let i = 0; i < 25; i++) await handle(operator, { op: "nonsense" });
    await handle(beta, { ...call, tool: "unknown" });
    const of = (user: string) => entries().filter((e) => e.user === user);
    expect([of("alpha").length, of("(operator)").length, of("beta").length]).toEqual([20, 25, 1]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(of("alpha").at(-1)).toEqual({ user: "alpha", op: "log", outcome: "refused", reason: "lines dropped", dropped: 5 });
  });

  it("has a line for a call before the backend runs it, joined to the one at its end", async () => {
    let during: Record<string, unknown>[] = [];
    const run = async () => ((during = entries()), "done");
    const handle = await helper({ tool: async () => ({ definition: DEFINITION, run }) });
    await handle(alpha, call);
    const about = { user: "alpha", op: "call", service: "posthog", tool: "read", callId: expect.any(String) };
    expect(during).toEqual([{ ...about, outcome: "started", reason: null }]);
    expect(entries()).toEqual([during[0], { ...about, outcome: "ok", reason: null }]);
    expect(entries()[1]!.callId).toBe(during[0]!.callId);
  });

  const failing: ServiceBackend = { tool: async () => ({ definition: DEFINITION, run: () => Promise.reject(new Error("boom")) }) };

  it("records a call that ran after a user used up the refusals", async () => {
    const handle = await helper(failing);
    for (let i = 0; i < 25; i++) await handle(alpha, { ...call, tool: "unknown" });
    await handle(alpha, call);
    expect(entries().at(-1)).toMatchObject({ user: "alpha", op: "call", outcome: "failed", tool: "read" });
  });

  it("sums up, per tool and outcome, the calls that ran beyond 60 a minute, once the minute ends", async () => {
    vi.useFakeTimers();
    let run: ServiceTool["run"] = async () => "done";
    const handle = await helper({ tool: async () => ({ definition: DEFINITION, run: (...a) => run(...a) }) });
    for (let i = 0; i < 62; i++) await handle(alpha, call);
    run = () => Promise.reject(new Error("boom"));
    await handle(alpha, call);
    run = () => new Promise(() => {});
    const slow = handle(alpha, call);
    await vi.advanceTimersByTimeAsync(20);
    await slow;
    run = async () => "done";
    await handle(beta, call);
    expect(entries().filter((e) => e.user === "alpha")).toHaveLength(120);
    expect(entries().filter((e) => e.user === "beta")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    const read = { service: "posthog", tool: "read" };
    expect(entries().at(-1)).toEqual({
      user: "alpha",
      op: "log",
      reason: "calls summarised",
      calls: [
        { ...read, outcome: "ok", count: 2 },
        { ...read, outcome: "failed", count: 1 },
        { ...read, outcome: "timed out", count: 1 },
      ],
    });
  });

  it("writes what it still holds, and each call still running, when the helper stops", async () => {
    let started = 0;
    let run: ServiceTool["run"] = async () => "done";
    const handle = await helper({ tool: async () => ({ definition: DEFINITION, run: (...a) => (started++, run(...a)) }) }, {}, 5000);
    for (let i = 0; i < 60; i++) await handle(alpha, call);
    run = () => new Promise(() => {});
    void handle(alpha, call);
    await vi.waitFor(() => expect(started).toBe(61));
    handle.close();
    expect(entries().at(-1)).toMatchObject({ user: "alpha", calls: [{ tool: "read", outcome: "failed", count: 1 }] });
    expect(await handle(alpha, call)).toEqual({ ok: false, error: "helper is stopping" });
    expect(started).toBe(61);
  });
});

describe("the list of services", () => {
  it("is refused with a word for it when it would not fit on the socket", async () => {
    const rules = Array.from({ length: 1000 }, (_, i) => ({ tool: `${i}`.padStart(128, "t"), mode: "off" as const }));
    const services = Array.from({ length: 8 }, (_, i) => ({ service: `s${i}`, connection, rules }));
    const handle = await helper(works, { users: [{ user: "alpha", wolves: ["w-1"], services }] });
    expect(await handle(alpha, { op: "list" })).toEqual({ ok: false, error: "list too large" });
  });
});

describe("tool lists", () => {
  const limits = { atOnce: 2, waitMs: 5000, listMs: 5000 };
  const tools = { op: "tools", service: "posthog" };
  const empty = { ok: true, tools: [] };

  function listing(listLimits = limits, names = ["alpha", "beta"]) {
    const started: string[] = [];
    const open: (() => void)[] = [];
    const list: ServiceBackend["list"] = (c, signal) =>
      new Promise((resolve, reject) => {
        started.push(c.key);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
        open.push(() => resolve({ tools: [], omitted: 0 }));
      });
    const wolves = names.map((user, i) => ({ user, wolfIds: [`w-${i + 1}`] }));
    const users = names.map((user, i) => ({
      user,
      wolves: [`w-${i + 1}`],
      services: [{ ...service, connection: { ...connection, key: user } }],
    }));
    const start = () => helper({ ...works, list }, { users }, 5000, true, { listLimits, config: { ...config, wolves } });
    const finish = async (count: number) => {
      open.shift()!();
      await vi.waitFor(() => expect(started).toHaveLength(count));
    };
    return { start, started, finish, open };
  }

  it("are read one per user at a time, so one user's many do not hold back another's", async () => {
    const { start, started, finish, open } = listing();
    const handle = await start();
    const asked = [handle(alpha, tools), handle(alpha, tools), handle(beta, tools)];
    await vi.waitFor(() => expect(started).toEqual(["alpha", "beta"]));
    await finish(3);
    open.splice(0).forEach((done) => done());
    expect(await Promise.all(asked)).toEqual([empty, empty, empty]);
  });

  it("are few at once over all users, who then take turns", async () => {
    const { start, started, finish, open } = listing({ ...limits, atOnce: 1 });
    const handle = await start();
    const asked = [handle(alpha, tools), handle(alpha, tools), handle(alpha, tools), handle(beta, tools)];
    await vi.waitFor(() => expect(started).toEqual(["alpha"]));
    await finish(2);
    await finish(3);
    await finish(4);
    open.splice(0).forEach((done) => done());
    await Promise.all(asked);
    expect(started).toEqual(["alpha", "beta", "alpha", "alpha"]);
  });

  it("are refused as too busy when no turn comes in time, for a call too", async () => {
    const { start } = listing({ ...limits, atOnce: 1, waitMs: 30 });
    const handle = await start();
    void handle(alpha, tools);
    expect(await handle(beta, tools)).toEqual({ ok: false, error: "too busy" });
    expect(await handle(beta, call)).toEqual({ ok: false, error: "too busy" });
  }, 2000);

  it("keep the place of a user whose wait ran out, ahead of those who asked later", async () => {
    const { start, started, finish } = listing({ ...limits, atOnce: 1, waitMs: 200 }, ["alpha", "beta", "gamma"]);
    const handle = await start();
    void handle(alpha, tools);
    expect(await handle(beta, tools)).toEqual({ ok: false, error: "too busy" });
    void handle({ operator: false, user: "gamma" }, tools);
    void handle(beta, tools);
    await finish(2);
    expect(started).toEqual(["alpha", "beta"]);
  }, 2000);

  it("are given up when the service takes too long, and the next one gets its turn", async () => {
    const { start, started } = listing({ ...limits, atOnce: 1, listMs: 30 });
    const handle = await start();
    const slow = handle(alpha, tools);
    void handle(beta, tools);
    expect(await slow).toEqual(failed);
    await vi.waitFor(() => expect(started).toEqual(["alpha", "beta"]));
  }, 2000);

  it("for the hub are read although calls of the same user fill every place and wait for a lookup", async () => {
    const lookup = () => new Promise<ServiceTool>((resolve) => setTimeout(() => resolve({ ...tool, run: () => new Promise(() => {}) }), 40));
    const handle = await helper({ ...works, tool: lookup }, {}, 5000, true, { listLimits: { atOnce: 1, waitMs: 100, listMs: 100 } });
    for (let i = 0; i < 8; i++) void handle(alpha, call);
    expect(await handle.catalogue("alpha", "posthog")).toMatchObject({ tools: [] });
    handle.close();
  }, 2000);

  it.each([
    ["the service or its key does not answer", new Error("refused: a text of the service"), "not_reachable"],
    ["it is more than the helper takes", new ListTooLarge(), "too_large"],
  ])("give the hub a fixed code when %s", async (_why, error, code) => {
    const handle = await helper({ ...works, list: async () => Promise.reject(error) });
    expect(await handle.catalogue("alpha", "posthog")).toEqual({ failed: code });
  });

  it("report no failure to the hub for a service the helper does not read", async () => {
    const handle = await helper();
    expect(await handle.catalogue("alpha", "nothing")).toBeUndefined();
  });

  it("that have to be cut for the hub keep every tool with a rule, and count the others", async () => {
    const tool = (name: string) => ({ name, definition: { description: "é".repeat(1000) }, hash: DEFINITION });
    const many = [...Array.from({ length: 1000 }, (_, i) => tool(`t${i}`)), tool("read")];
    const handle = await helper({ ...works, list: async () => ({ tools: many, omitted: 3 }) });
    const body = (await handle.catalogue("alpha", "posthog")) as HelperCatalogueBody;
    expect([body.tools.some((t) => t.name === "read"), body.tools.length, body.omitted]).toEqual([true, 1000, 4]);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(1536 * 1024);
  });
});

// wolfpack-test: no-cache
import { generateMachineKeyPair, seal } from "@wolfpack/client/runtime";
import { gatewayOn } from "@wolfpack/gateway";
import { fakeNetwork, fakeService, KEY } from "@wolfpack/gateway/testing";
import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { gatewayBackend } from "./gateway-backend.js";
import { boundTo, type State, statementOf } from "./state.js";
import { canonicalJson, helperKeySealContext, signedBytes } from "./statement.js";
import { approve, declareReplaced, judge, readsMarked, sameKey, type SignedChange, stateHashOf } from "./verify.js";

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
const empty: State = {
  format: 2,
  helperId: "helper-1",
  version: 4,
  used: ["ch-old"],
  users: [],
  blocks: [],
  waiting: [],
  boundTo: "",
  localDisconnects: [],
};
const NOW = 1_900_000_000_000;
const HOUR = 3_600_000;
const change = { kind: "disconnect", service: "posthog" };
const base = {
  format: 1,
  hostId: "host-1",
  helperId: "helper-1",
  user: "alpha",
  wolves: ["w-1"],
  version: 5,
  changeId: "ch-1",
  deviceId: "dv-1",
  issuedAt: NOW,
  expiresAt: NOW + HOUR,
  change,
};
const signText = (statement: string, key = hub.privateKey): SignedChange => ({
  statement,
  signature: sign(null, signedBytes(statement), key).toString("base64url"),
});
const signed = (patch: object = {}, key = hub.privateKey) => signText(canonicalJson({ ...base, ...patch }), key);

let machine: Awaited<ReturnType<typeof generateMachineKeyPair>>;
beforeAll(async () => {
  machine = await generateMachineKeyPair();
});
const judged = (s: SignedChange, state = empty) => judge(config, state, machine.privateKeyPkcs8, s, NOW);

const keyChange = async (
  patch: {
    address?: string;
    sha?: string;
    sealedFor?: object;
    version?: number;
    changeId?: string;
    privateOrigin?: string;
    movedFromWolf?: true;
    key?: string;
    header?: string;
    sealedAt?: number;
    service?: string;
    user?: "alpha" | "beta";
  } = {},
) => {
  const changeId = patch.changeId ?? "ch-1";
  const address = patch.address ?? "https://a.example/mcp";
  const bound = {
    service: patch.service ?? "posthog",
    serviceKind: "posthog",
    address,
    header: patch.header ?? "Authorization",
    privateOrigin: patch.privateOrigin,
    movedFromWolf: patch.movedFromWolf,
  };
  const context = helperKeySealContext({ ...bound, hostId: "host-1", user: patch.user ?? "alpha", changeId, ...patch.sealedFor });
  const sealed = await seal(machine.publicKey, { ...context, key: patch.key ?? "k-secret", issuedAt: patch.sealedAt ?? NOW });
  const sealedSha256 = patch.sha ?? createHash("sha256").update(sealed).digest("hex");
  const user = patch.user ?? "alpha";
  const who = { user, wolves: user === "alpha" ? ["w-1"] : ["w-2"] };
  return { ...signed({ ...who, changeId, version: patch.version ?? 5, change: { kind: "key", sealedSha256, ...bound } }), sealed };
};

const confirmed = async (change: SignedChange, state: State, answer: boolean | "none" = false): Promise<State> => {
  const held = { ...state, boundTo: boundTo(config), waiting: [...state.waiting, change] };
  const sha256 = createHash("sha256").update(change.statement).digest("hex");
  const given = answer === "none" ? {} : { inWolfFiles: answer };
  const asked = { changeId: statementOf(change).changeId, sha256, stateHash: stateHashOf(held), ...given };
  const verdict = await approve(config, config, held, machine.privateKeyPkcs8, asked, NOW);
  if (!verdict.ok) throw new Error(verdict.reason);
  return verdict.state;
};

describe("judge", () => {
  it("applies a valid change and records its version and ID, leaving the old state alone", async () => {
    const verdict = await judged(signed());
    expect(verdict).toMatchObject({ ok: true, state: { version: 5, used: ["ch-old", "ch-1"], users: [{ user: "alpha", wolves: ["w-1"] }] } });
    expect(empty).toMatchObject({ version: 4, used: ["ch-old"], users: [] });
  });

  it.each<[string, () => SignedChange, string]>([
    ["another key", () => signed({}, generateKeyPairSync("ed25519").privateKey), "bad signature"],
    [
      "a signature without the purpose prefix",
      () => ({ statement: canonicalJson(base), signature: sign(null, Buffer.from(canonicalJson(base)), hub.privateKey).toString("base64url") }),
      "bad signature",
    ],
    ["text changed after signing", () => ({ ...signed(), statement: canonicalJson({ ...base, user: "beta" }) }), "bad signature"],
    ["non-canonical text", () => signText(JSON.stringify(base)), "not canonical"],
    ["an unknown field", () => signed({ extra: 1 }), "bad statement"],
    ["an unknown change kind", () => signed({ change: { kind: "wipe" } }), "bad statement"],
    ["another host", () => signed({ hostId: "host-2" }), "other host"],
    ["another helper", () => signed({ helperId: "helper-2" }), "other helper"],
    ["an unlisted user", () => signed({ user: "gamma" }), "user not listed"],
    ["a wolf list other than the config's", () => signed({ wolves: ["w-1", "w-9"] }), "wolf list does not match"],
    ["a version gap", () => signed({ version: 6 }), "wrong version"],
    ["a version gone back", () => signed({ version: 4 }), "wrong version"],
    ["a used change ID", () => signed({ changeId: "ch-old" }), "change already used"],
    ["an expired statement", () => signed({ issuedAt: NOW - HOUR, expiresAt: NOW }), "expired"],
    ["an issue time in the future", () => signed({ issuedAt: NOW + 120_000, expiresAt: NOW + HOUR }), "issued in the future"],
    [
      "a widening change that lives over a day",
      () =>
        signed({
          expiresAt: NOW + 24 * HOUR + 1,
          change: { kind: "rules", service: "posthog", rules: [{ tool: "r", mode: "allow", definition: "d".repeat(64) }] },
        }),
      "lifetime too long",
    ],
    ["an approval for no waiting ask", () => signed({ expiresAt: NOW + 24 * HOUR, change: { kind: "approval", digest: "a".repeat(64) } }), "no such ask"],
    [
      "an approval that lives over a day",
      () => signed({ expiresAt: NOW + 25 * HOUR, change: { kind: "approval", digest: "a".repeat(64) } }),
      "lifetime too long",
    ],
    ["an oversized statement", () => signed({ deviceId: "d".repeat(1_100_000) }), "too large"],
  ])("refuses %s", async (_name, make, reason) => {
    expect(await judged(make())).toEqual({ ok: false, reason });
  });

  it("takes a key only when the sealed text matches the signed hash and was sealed for this service and address", async () => {
    expect(await judged(await keyChange())).toMatchObject({ ok: true, waiting: true, state: { users: [] } });
    expect(await confirmed(await keyChange(), empty)).toMatchObject({ users: [{ services: [{ connection: { key: "k-secret" } }] }] });
    expect(await judged(await keyChange({ sha: "0".repeat(64) }))).toEqual({ ok: false, reason: "sealed key does not match" });
    const unopened = { ok: false, reason: "sealed key cannot be opened" };
    expect(await judged(await keyChange({ sealedFor: { service: "other" } }))).toEqual(unopened);
    expect(await judged(await keyChange({ sealedFor: { user: "beta" } }))).toEqual(unopened);
    expect(await judged(await keyChange({ sealedFor: { address: "https://b.example/mcp" } }))).toEqual(unopened);
  });

  it.each<[string, { key?: string; header?: string }]>([
    ["a key under 8 characters", { key: "k-short" }],
    ["a key a header cannot hold", { key: "k-secrét-key" }],
    ["the header Accept", { header: "Accept" }],
    ["the header Accept-Encoding", { header: "Accept-Encoding" }],
    ["a header the protocol uses", { header: "Mcp-Session-Id" }],
  ])("refuses at once %s, which no call could send", async (_name, patch) => {
    expect(await judged(await keyChange(patch))).toEqual({ ok: false, reason: "key or header cannot be used" });
  });

  it("refuses a key sealed longer ago than a widening change lives, so that a hub cannot bring an old one back", async () => {
    expect(await judged(await keyChange({ sealedAt: NOW - 24 * HOUR - 120_000 }))).toEqual({ ok: false, reason: "expired" });
    expect(await judged(await keyChange({ sealedAt: NOW - 23 * HOUR }))).toMatchObject({ ok: true });
  });

  const entryOf = (state: State, user = "alpha", service = "posthog") => state.users.find((u) => u.user === user)?.services.find((s) => s.service === service);
  const marks = (state: State, user?: string, service?: string) => {
    const entry = entryOf(state, user, service);
    return entry !== undefined && readsMarked(state, entry);
  };
  const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");
  const junk = (count: number) => Array.from({ length: count }, (_, i) => i.toString(16).padStart(64, "0"));
  const heardBy = async (change: SignedChange, state: State = empty): Promise<State> => {
    const verdict = await judged(change, state);
    return verdict.heard ?? state;
  };

  it("puts a moved key into effect marked, without asking", async () => {
    const moved = await keyChange({ movedFromWolf: true });
    expect(await judged(moved)).toMatchObject({ ok: true, waiting: true });
    expect(marks(await confirmed(moved, empty, "none"))).toBe(true);
  });

  it("remembers a moved key from the moment it waits, for any user and connection that gets it again", async () => {
    const later = await heardBy(await keyChange({ movedFromWolf: true }));
    const again = await confirmed(await keyChange({ changeId: "ch-2", service: "other", user: "beta" }), later, "none");
    expect(marks(again, "beta", "other")).toBe(true);
    const fresh = await confirmed(await keyChange({ changeId: "ch-3", key: "k-another" }), later);
    expect(marks(fresh)).toBe(false);
  });

  it.each<[string, Parameters<typeof keyChange>[0], string]>([
    ["expired", { sealedAt: NOW - 26 * HOUR }, "expired"],
    ["of the wrong version", { version: 9 }, "wrong version"],
  ])("remembers a moved key also from a change that is %s, and changes nothing else", async (_name, patch, reason) => {
    const verdict = await judged(await keyChange({ movedFromWolf: true, ...patch }));
    expect(verdict).toEqual({ ok: false, reason, heard: { ...empty, heard: [hashOf("k-secret")] } });
  });

  it("keeps a connection marked under a new key, and knows that key again after a disconnect", async () => {
    const connected = await confirmed(await keyChange({ movedFromWolf: true }), empty);
    const renewed = await confirmed(await keyChange({ changeId: "ch-2", key: "k-another" }), connected, "none");
    expect(marks(renewed)).toBe(true);
    const gone = await confirmed(signed({ changeId: "ch-off" }), renewed);
    expect(marks(await confirmed(await keyChange({ changeId: "ch-3", key: "k-another" }), gone, "none"))).toBe(true);
  });

  it("approves a key it has no mark for only with an answer, and marks it on a yes", async () => {
    const plain = await keyChange();
    await expect(confirmed(plain, empty, "none")).rejects.toThrow("say whether the key was in the wolf's files");
    expect(marks(await confirmed(plain, empty, false))).toBe(false);
    expect(marks(await confirmed(plain, empty, true))).toBe(true);
  });

  it("knows a key again with a leading Bearer", async () => {
    const later = await heardBy(await keyChange({ movedFromWolf: true, key: "k-secret" }));
    const again = await confirmed(await keyChange({ changeId: "ch-2", key: "Bearer k-secret" }), later, "none");
    expect(marks(again)).toBe(true);
  });

  it("stores a key typed with Bearer without it, so it is sent once and hidden when it comes back bare", async () => {
    const read = { name: "read", inputSchema: { type: "object" } };
    const result = () => ({ content: [{ type: "text", text: `you sent ${KEY}` }] });
    const service = await fakeService({ tools: () => ({ tools: [read] }), result });
    try {
      const typed = { key: `bEARER  ${KEY}`, address: service.url, privateOrigin: service.origin };
      const state = await confirmed(await keyChange(typed), empty);
      const { connection } = state.users[0]!.services[0]!;
      const signal = AbortSignal.timeout(5000);
      const tool = await gatewayBackend(gatewayOn(fakeNetwork()).connectService).tool(connection, "read", signal);
      expect(await tool.run!({}, signal)).toMatchObject({ text: "you sent [hidden]" });
      expect(service.seen.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`);
      await tool.done?.();
      expect(connection.key).toBe(KEY);
    } finally {
      await service.close();
    }
  });

  it.each(["Bearer", "bearer   "])("refuses '%s' with no key behind it", async (key) => {
    expect(await judged(await keyChange({ key }))).toMatchObject({ ok: false, reason: "key or header cannot be used" });
  });

  it("keeps a leading Bearer in a key for another header", async () => {
    const state = await confirmed(await keyChange({ header: "X-Api-Key", key: "Bearer abc" }), empty);
    expect(state.users[0]!.services[0]!.connection.key).toBe("Bearer abc");
  });

  it("lets no number of moved keys push out the mark of a stored connection, or block a key", async () => {
    const connected = await confirmed(await keyChange(), empty);
    const told = await heardBy(await keyChange({ changeId: "ch-2", movedFromWolf: true }), connected);
    const flooded = await heardBy(await keyChange({ changeId: "ch-3", movedFromWolf: true, key: "k-junk", version: 9 }), { ...told, heard: junk(256) });
    expect(flooded.heard).toEqual([...junk(256).slice(1), hashOf("k-junk")]);
    expect(marks(flooded)).toBe(true);
    const fresh = await keyChange({ changeId: "ch-4", key: "k-fresh-key", service: "other" });
    expect(marks(await confirmed(fresh, { ...flooded, heard: junk(256) }), "alpha", "other")).toBe(false);
  });

  it("refuses to put a marked key into effect once it can remember no more", async () => {
    const full = { ...empty, marked: junk(4096) };
    const moved = await keyChange({ movedFromWolf: true });
    expect(await judged(moved, full)).toMatchObject({ ok: true, waiting: true });
    await expect(confirmed(moved, full, "none")).rejects.toThrow("too many marked keys");
    await expect(confirmed(await keyChange(), full, true)).rejects.toThrow("too many marked keys");
    expect(marks(await confirmed(await keyChange(), full, false))).toBe(false);
  });

  it("takes the mark off a key everywhere when it is declared replaced, and off no earlier key", async () => {
    const first = await confirmed(await keyChange({ movedFromWolf: true }), empty);
    const renewed = await confirmed(await keyChange({ changeId: "ch-2", key: "k-another" }), first);
    const both = await confirmed(await keyChange({ changeId: "ch-3", key: "k-another", service: "other", user: "beta" }), renewed, "none");
    expect(sameKey(both, "alpha", entryOf(both)!)).toEqual([{ user: "beta", service: "other" }]);
    const asked = { user: "alpha", service: "posthog", stateHash: stateHashOf(both) };
    expect(declareReplaced(config, both, { ...asked, stateHash: "0".repeat(64) })).toEqual({ ok: false, reason: "state changed, start again" });
    expect(declareReplaced(config, both, { ...asked, service: "mail" })).toEqual({ ok: false, reason: "not connected" });
    const verdict = declareReplaced(config, both, asked);
    if (!verdict.ok) throw new Error(verdict.reason);
    expect([marks(verdict.state), marks(verdict.state, "beta", "other")]).toEqual([false, false]);
    const again = { ...asked, stateHash: stateHashOf(verdict.state) };
    expect(declareReplaced(config, verdict.state, again)).toEqual({ ok: false, reason: "that key is not marked" });
    expect(marks(await confirmed(await keyChange({ changeId: "ch-4" }), verdict.state, "none"))).toBe(true);
  });

  it("drops the mark a waiting key took from its connection when that is declared replaced, not the mark of a moved one", async () => {
    const connected = await confirmed(await keyChange({ movedFromWolf: true }), empty);
    const wait = async (change: SignedChange, state: State) => {
      const verdict = await judged(change, state);
      if (!verdict.ok) throw new Error(verdict.reason);
      return verdict.state;
    };
    const plain = await keyChange({ changeId: "ch-plain", service: "mail" });
    const moved = await keyChange({ changeId: "ch-moved", service: "docs", version: 6, movedFromWolf: true });
    const waiting = await wait(moved, await wait(plain, connected));
    expect(sameKey(waiting, "alpha", entryOf(waiting)!)).toEqual([
      { user: "alpha", service: "mail", changeId: "ch-plain" },
      { user: "alpha", service: "docs", changeId: "ch-moved", moved: true },
    ]);
    const verdict = declareReplaced(config, waiting, { user: "alpha", service: "posthog", stateHash: stateHashOf(waiting) });
    if (!verdict.ok) throw new Error(verdict.reason);
    await expect(confirmed(plain, verdict.state, "none")).rejects.toThrow("say whether the key was in the wolf's files");
    expect(marks(await confirmed(moved, verdict.state, "none"), "alpha", "docs")).toBe(true);
  });

  it("turns every tool off, and drops waiting rules, when a confirmed key moves to another address", async () => {
    const rules = [{ tool: "read", mode: "allow", definition: "d".repeat(64) }];
    const allow = signed({ changeId: "ch-allow", change: { kind: "rules", service: "posthog", rules } });
    const connected = await confirmed(await keyChange(), empty);
    const allowed = { ...(await confirmed(allow, connected)), waiting: [allow] };
    expect(await confirmed(await keyChange(), allowed)).toMatchObject({ users: [{ services: [{ rules }] }], waiting: [allow] });
    const moved = await confirmed(await keyChange({ address: "https://b.example/mcp" }), allowed);
    expect(moved).toMatchObject({ users: [{ services: [{ rules: [] }] }], waiting: [] });
  });

  it("lets only a change that widens nothing live up to 30 days", async () => {
    const DAY = 24 * HOUR;
    const lives = async (patch: object, days: number, state = empty) => judged(signed({ expiresAt: NOW + days * DAY, change: patch }), state);
    const blocked = { ...empty, blocks: [{ service: "posthog" }] };
    expect(await lives({ kind: "disconnect", service: "posthog" }, 30)).toMatchObject({ ok: true });
    expect(await lives({ kind: "blocks", blocks: [{ service: "posthog" }, { service: "other" }] }, 30, blocked)).toMatchObject({ ok: true });
    const tooLong = { ok: false, reason: "lifetime too long" };
    expect(await lives({ kind: "blocks", blocks: [{ service: "other" }] }, 2, blocked)).toEqual(tooLong);
    expect(await lives({ kind: "disconnect", service: "posthog" }, 31)).toEqual(tooLong);
    const allow = { kind: "rules", service: "posthog", rules: [{ tool: "read", mode: "allow", definition: "d".repeat(64) }] };
    expect(await lives(allow, 2)).toEqual(tooLong);
  });

  it("stores nothing for turning off a tool that has no rule, and keeps a listed tool turned off", async () => {
    const allow = { tool: "read", mode: "allow", definition: "d".repeat(64) };
    const connected = await confirmed(await keyChange(), empty);
    const listed = await confirmed(signed({ change: { kind: "rules", service: "posthog", rules: [allow] } }), connected);
    const unlisted = Array.from({ length: 998 }, (_, i) => ({ tool: `t${i}`, mode: "off" }));
    const rules = [{ ...allow, tool: "t0" }, ...unlisted, { tool: "read", mode: "off" }];
    const verdict = await judged(signed({ change: { kind: "rules", service: "posthog", rules } }), listed);
    expect(verdict).toMatchObject({ ok: true, state: { users: [{ services: [{ rules: [{ tool: "read", mode: "off" }] }] }] } });
  });

  it("counts no stored service after a changed wolves list, so the same rule widens again", async () => {
    const rules = [{ tool: "read", mode: "allow" as const, definition: "d".repeat(64) }];
    const connection = { kind: "posthog", key: "k", address: "https://a.example/mcp", header: "Authorization" };
    const state = { ...empty, users: [{ user: "alpha", wolves: ["w-1", "w-3"], services: [{ service: "posthog", connection, rules }] }] };
    const change = { kind: "rules", service: "posthog", rules };
    expect(await judged(signed({ expiresAt: NOW + 48 * HOUR, change }), state)).toEqual({ ok: false, reason: "lifetime too long" });
  });

  it("refuses rules for a service that has no connection", async () => {
    const rules = [{ tool: "read", mode: "off" }];
    expect(await judged(signed({ change: { kind: "rules", service: "posthog", rules } }))).toEqual({ ok: false, reason: "not connected" });
  });

  it("takes a plain http address only with the private origin that matches it", async () => {
    const address = "http://10.0.0.5:8000/mcp";
    expect(await judged(await keyChange({ address }))).toEqual({ ok: false, reason: "bad statement" });
    expect(await judged(await keyChange({ address, privateOrigin: "http://10.0.0.6:8000" }))).toEqual({ ok: false, reason: "bad statement" });
    expect(await judged(await keyChange({ address, privateOrigin: "http://10.0.0.5:8000" }))).toMatchObject({ ok: true });
  });

  it("refuses a block on anything but a kind name or a canonical origin", async () => {
    const block = (service: string) => judged(signed({ change: { kind: "blocks", blocks: [{ service }] } }));
    for (const service of ["https://A.example", "https://a.example/", "https://a.example:443", "Post Hog"])
      expect(await block(service)).toEqual({ ok: false, reason: "bad statement" });
    expect(await block("https://a.example")).toMatchObject({ ok: true });
  });

  it.each(["a.example.", "a.example%2e", "a.example\u3002"])("refuses the host %j, which ends in a dot, as an address or a block", async (host) => {
    const bad = { ok: false, reason: "bad statement" };
    expect(await judged(await keyChange({ address: `https://${host}/mcp` }))).toEqual(bad);
    expect(await judged(await keyChange({ address: `http://${host}/mcp`, privateOrigin: `http://${host}` }))).toEqual(bad);
    expect(await judged(signed({ change: { kind: "blocks", blocks: [{ service: `https://${host}` }] } }))).toEqual(bad);
  });

  it("refuses a service name or block with a dot, so a bare host cannot pass as a kind", async () => {
    const bad = { ok: false, reason: "bad statement" };
    expect(await judged(signed({ change: { kind: "blocks", blocks: [{ service: "a.example" }] } }))).toEqual(bad);
    expect(await judged(signed({ change: { kind: "disconnect", service: "a.example" } }))).toEqual(bad);
  });

  it("accepts the shared test vector a signer must reproduce", async () => {
    const vector = JSON.parse(readFileSync(new URL("./__fixtures__/statement-vector.json", import.meta.url), "utf8"));
    const trusting = { ...config, hubKey: createPublicKey(vector.publicKey), wolves: [{ user: "alpha", wolfIds: ["w-2", "w-1"] }] };
    const connection = { kind: "example", key: "k", address: "https://a.example/mcp", header: "Authorization" };
    const owner = { user: "alpha", wolves: ["w-1", "w-2"], services: [{ service: "example", connection, rules: [] }] };
    const verdict = await judge(trusting, { ...empty, version: 0, users: [owner] }, machine.privateKeyPkcs8, vector, NOW);
    expect(verdict).toMatchObject({ ok: true, state: { version: 1 } });
  });
});

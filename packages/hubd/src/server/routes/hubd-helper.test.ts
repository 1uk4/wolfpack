import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { generateMachineKeyPair, helperTokenSealContext, keyFingerprint, unseal } from "@wolfpack/client/runtime";
import { V1_ROUTES } from "@wolfpack/protocol";
import { canonicalJson, signedText, StatementSchema } from "@wolfpack/protocol/helper";
import { HelperDeliveryResponseSchema } from "@wolfpack/protocol/helper-link";
import { loadOrCreateHelperKey, newHelperKey } from "../../adapters/helper-key.js";
import { createHelperStore } from "../../services/helpers/helper-store.js";
import { createTokenStore } from "../../services/auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { bearer, standardCast } from "../../testing/tokens.js";

const disk = vi.hoisted(() => ({ fails: undefined as ((to: string, from: string) => boolean) | undefined }));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const renameSync: typeof real.renameSync = (from, to) => {
    if (disk.fails?.(String(to), String(from))) throw new Error("disk full");
    real.renameSync(from, to);
  };
  return { ...real, renameSync };
});

let dir = "";
let hub: HubServer;
let owner: Record<string, string>;
let w1: Record<string, string>;
let helper: Record<string, string>;
let publicKey = "";
const privateKeys = new Map<string, Uint8Array>();
let fingerprint = "";
let hubPem = "";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-helper-"));
  hub = await createHubServer({ dataDir: dir, port: 0 });
  ({ operator: owner, wolf: w1 } = await standardCast(hub));
  publicKey = await keyPair();
  fingerprint = await keyFingerprint(publicKey);
});
afterEach(async () => {
  disk.fails = undefined;
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const res = await fetch(hub.url + path, {
    method,
    headers: { ...who, "Content-Type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function ok(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await call(who, method, path, body);
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}
const newCode = (hostId = "h1") => {
  loadOrCreateHelperKey(dir);
  return createHelperStore(dir).mintCode(hostId).code;
};
const enrolBody = (code: string, helperId = "helper-1") => ({ code, hostId: "h1", helperId, publicKey, wolves: [{ user: "alpha", wolfIds: ["w1"] }] });
async function keyPair() {
  const made = await generateMachineKeyPair();
  privateKeys.set(made.publicKey, made.privateKeyPkcs8);
  return made.publicKey;
}
async function enrol(helperId = "helper-1", over: Partial<ReturnType<typeof enrolBody>> = {}) {
  const out = await ok({}, "POST", "/v1/helper/enrol", { ...enrolBody(newCode(over.hostId), helperId), ...over });
  helper = bearer(
    (await unseal(privateKeys.get(over.publicKey ?? publicKey)!, out.sealedToken, helperTokenSealContext({ hostId: over.hostId ?? "h1", helperId }))).key,
  );
  hubPem = out.hubKey;
}

const W1 = "/v1/wolves/w1";
const create = (extra: Record<string, unknown> = {}) =>
  call(owner, "POST", `${W1}/connections`, {
    id: "cn-a",
    changeId: "ch-a",
    service: "other",
    name: "Acme",
    url: "https://tools.example.com/mcp",
    fingerprint,
    sealed: "v1.SEALED",
    runsOn: "helper",
    ...extra,
  });
const connection = async () => (await ok(owner, "GET", `${W1}/connections`)).connections[0];
async function changes() {
  const delivery = HelperDeliveryResponseSchema.parse(await ok(helper, "GET", "/v1/helper/changes"));
  return delivery.changes.map((c) => {
    expect(verify(null, Buffer.from(signedText(c.statement)), createPublicKey(hubPem), Buffer.from(c.signature, "base64url"))).toBe(true);
    expect(canonicalJson(JSON.parse(c.statement))).toBe(c.statement);
    return StatementSchema.parse(JSON.parse(c.statement));
  });
}
const ack = (changeId: string, version: number, outcome = "applied", extra: object = {}) =>
  ok(helper, "POST", "/v1/helper/ack", { changeId, version, outcome, ...extra });

const HASH = "sha256:0123456789abcdef";
const publish = (names: string[]) =>
  ok(helper, "PUT", "/v1/helper/catalogue", {
    user: "alpha",
    service: "cn-a",
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: names.map((name) => ({ name, hash: HASH, description: "d", hints: {}, schemaBytes: 2 })),
  });
const rules = (list: [string, "allow" | "off"][]) =>
  call(owner, "PUT", `${W1}/connections/cn-a/rules`, { rules: list.map(([tool, mode]) => (mode === "off" ? { tool, mode } : { tool, mode, hash: HASH })) });
const connected = async () => {
  await enrol();
  expect((await create()).status).toBe(200);
  await changes();
  await ack("ch-a", 1, "waiting");
  await ack("ch-a", 1);
  await publish(["read", "write"]);
};

describe("helper enrolment", () => {
  it("answers a wrong, used and expired code alike, hands out one token per code, and keeps the signing key private", async () => {
    const code = newCode();
    await ok({}, "POST", "/v1/helper/enrol", enrolBody(code));
    const used = await call({}, "POST", "/v1/helper/enrol", enrolBody(code, "helper-2"));
    const wrong = await call({}, "POST", "/v1/helper/enrol", enrolBody("0".repeat(20), "helper-2"));
    const stale = createHelperStore(dir, () => Date.now() - 11 * 60_000).mintCode("h1").code;
    const expired = await call({}, "POST", "/v1/helper/enrol", enrolBody(stale, "helper-2"));
    const said = (r: typeof used) => [r.status, r.body.error.message];
    expect(said(used)).toEqual([401, "that code does not work; make a new one on the hub"]);
    expect([said(wrong), said(expired)]).toEqual([said(used), said(used)]);
    expect(statSync(join(dir, "auth", "helper-signing-key.json")).mode & 0o777).toBe(0o600);
  });

  it("limits failed attempts and a body over the cap", async () => {
    const long = `${" ".repeat(70_000)}${JSON.stringify(enrolBody(newCode()))}`;
    expect((await call({}, "POST", "/v1/helper/enrol", long)).status).not.toBe(200);
    loadOrCreateHelperKey(dir);
    const elsewhere = createHelperStore(dir).mintCode("h2").code;
    expect((await call({}, "POST", "/v1/helper/enrol", enrolBody(elsewhere))).status).toBe(401);
    expect((await call({}, "POST", "/v1/helper/enrol", enrolBody(newCode(), "helper.tmp"))).status).toBe(401);
    for (let i = 0; i < 8; i++) expect((await call({}, "POST", "/v1/helper/enrol", enrolBody("0".repeat(20)))).status).toBe(401);
    expect((await call({}, "POST", "/v1/helper/enrol", enrolBody(newCode()))).status).toBe(429);
  });

  it("opens the helper routes to a helper token only, and nothing else to it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    await enrol();
    const store = createTokenStore(dir);
    const others = [w1, bearer(store.issue("wolf:w1@h1", "w").token), bearer(store.issue("machine:h1", "m").token), {}];
    const routes = [
      ["GET", "/v1/helper/changes"],
      ["POST", "/v1/helper/ack"],
      ["PUT", "/v1/helper/status"],
      ["PUT", "/v1/helper/catalogue"],
    ] as const;
    const refused = async (who: Record<string, string>, [method, path]: (typeof routes)[number]) =>
      (await call(who, method, path, method === "GET" ? undefined : {})).status;
    for (const route of routes) expect(await refused(owner, route), route[1]).toBe(401);
    for (const who of others) {
      vi.setSystemTime(Date.now() + 2 * 60_000);
      for (const route of routes) expect(await refused(who, route), route[1]).toBe(401);
    }
    vi.setSystemTime(Date.now() + 2 * 60_000);
    for (let i = 0; i < 10; i++) expect(await refused(owner, routes[0])).toBe(401);
    expect(await refused(owner, routes[0])).toBe(429);
    await ok(helper, "GET", "/v1/helper/changes");
    const open = new Set(["/healthz", "/pair", "/v1/install", "/v1/pair"]);
    for (const r of V1_ROUTES.filter((x) => !open.has(x.path) && !x.path.startsWith("/v1/helper/"))) {
      const path = r.path.replace(/:[A-Za-z]+/g, "nope");
      const res = await fetch(hub.url + path, { method: r.method, headers: helper });
      await res.body?.cancel();
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
    }
  });

  it("keeps only the newest of the enrolments that never called", async () => {
    await enrol();
    const first = helper;
    await enrol("helper-2");
    expect(
      createHelperStore(dir)
        .active()
        .map((r) => r.helperId),
    ).toEqual(["helper-2"]);
    expect((await create()).status).toBe(200);
    expect(await changes()).toMatchObject([{ change: { kind: "key" } }]);
    expect(
      createHelperStore(dir)
        .active()
        .map((r) => r.helperId),
    ).toEqual(["helper-2"]);
    expect((await call(first, "GET", "/v1/helper/changes")).status).toBe(401);
  });

  it("counts an earlier enrolment that never called again once the newer one is revoked", async () => {
    await enrol();
    const first = helper;
    await enrol("helper-2", { publicKey: await keyPair() });
    createHelperStore(dir).revoke("helper-2");
    expect((await call(helper, "GET", "/v1/helper/changes")).status).toBe(401);
    await ok(first, "GET", "/v1/helper/changes");
  });

  it("shows the owner the helper's agents, since when it is enrolled, one still to call and a changed key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    await hub.close();
    hub = await createHubServer({ dataDir: dir, port: 0 });
    const shown = async () => (await ok(owner, "GET", `${W1}/connections`)).helper;
    const first = "2026-05-01T10:00:00.000Z";
    vi.setSystemTime(new Date(first));
    await enrol();
    expect(await shown()).toMatchObject({ wolves: ["w1"], enrolledAt: first, pendingEnrolment: { enrolledAt: first } });
    await changes();
    expect(await shown()).not.toHaveProperty("pendingEnrolment");
    const second = "2026-05-02T10:00:00.000Z";
    vi.setSystemTime(new Date(second));
    await enrol("helper-2", { publicKey: await keyPair() });
    const still = await shown();
    expect(still).toMatchObject({ enrolledAt: first, fingerprint, pendingEnrolment: { enrolledAt: second, keyChanged: true } });
    expect(still).not.toHaveProperty("keyChanged");
    await changes();
    const now = await shown();
    expect(now).toMatchObject({ enrolledAt: second, keyChanged: true });
    expect(now).not.toHaveProperty("pendingEnrolment");
  });

  it("says the key changed only against a key that was in force here", async () => {
    const other = await keyPair();
    const shown = async () => (await ok(owner, "GET", `${W1}/connections`)).helper;
    await enrol();
    await changes();
    await enrol("helper-2", { publicKey: other });
    await enrol("helper-3");
    await changes();
    expect(await shown()).not.toHaveProperty("keyChanged");
    await enrol("helper-4", { publicKey: other });
    await changes();
    expect(await shown()).toMatchObject({ keyChanged: true });
  });

  it("does not go back to an older record when the last one cannot be read", async () => {
    await enrol();
    await changes();
    await enrol("helper-2");
    await changes();
    writeFileSync(join(dir, "helpers", "records", "helper-2"), "{");
    createHelperStore(dir).revoke("helper-2");
    await enrol("helper-3");
    await changes();
    expect(createHelperStore(dir).read("helper-3")).not.toHaveProperty("formerly");
  });

  it("refuses a revoked helper on its next request, and the earlier helper once the new one has called", async () => {
    await enrol();
    const first = helper;
    await ok(first, "GET", "/v1/helper/changes");
    await enrol("helper-2");
    await ok(first, "GET", "/v1/helper/changes");
    await ok(helper, "GET", "/v1/helper/changes");
    expect((await call(first, "GET", "/v1/helper/changes")).status).toBe(401);
    createHelperStore(dir).revoke("helper-2");
    expect((await call(helper, "GET", "/v1/helper/changes")).status).toBe(401);
  });

  it("gives an enrolment with a copied public key nothing it can call with, and the earlier helper goes on", async () => {
    await connected();
    const first = helper;
    const copied = await ok({}, "POST", "/v1/helper/enrol", enrolBody(newCode(), "helper-2"));
    expect(Object.keys(copied).sort()).toEqual(["hubKey", "sealedToken"]);
    const other = (await generateMachineKeyPair()).privateKeyPkcs8;
    await expect(unseal(other, copied.sealedToken, helperTokenSealContext({ hostId: "h1", helperId: "helper-2" }))).rejects.toThrow("operation failed");
    expect((await call(bearer(copied.sealedToken), "GET", "/v1/helper/changes")).status).toBe(401);
    await ok(first, "GET", "/v1/helper/changes");
    expect((await create({ id: "cn-b", changeId: "ch-b" })).status).toBe(200);
    expect(await changes()).toMatchObject([{ change: { kind: "key", service: "cn-b" } }]);
  });

  it("lets a new helper wait for its first call without a time limit, and gives it no connections meanwhile", async () => {
    await enrol();
    const first = helper;
    await ok(first, "GET", "/v1/helper/changes");
    await enrol("helper-2");
    expect(createHelperStore(dir).read("helper-2")!.unheard).toBe(true);
    expect(
      createHelperStore(dir)
        .active()
        .map((r) => r.helperId),
    ).toEqual(["helper-1"]);
    await ok(helper, "GET", "/v1/helper/changes");
    expect((await call(first, "GET", "/v1/helper/changes")).status).toBe(401);
  });
});

describe("enrolling a computer again", () => {
  const report = (services: object[]) => ok(helper, "PUT", "/v1/helper/status", { version: 0, waiting: [], localDisconnects: [], services });
  const remove = async () => (await ok(owner, "DELETE", `${W1}/connections/cn-a`)).connection;
  const again = async (over: Parameters<typeof enrol>[1] = {}) => {
    await connected();
    await enrol("helper-2", over);
    return changes();
  };
  const restart = async () => {
    await hub.close();
    hub = await createHubServer({ dataDir: dir, port: 0 });
  };
  const enrolledWhileUnreadable = async () => {
    await connected();
    const file = join(dir, "connections", "w1", "state.json");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, "{");
    await restart();
    await enrol("helper-2");
    await changes();
    return async () => {
      writeFileSync(file, text);
      await restart();
    };
  };

  it.each(["queued", "on its way", "asked before the new helper called"])(
    "carries an Off that was %s over to the new helper, and no widening",
    async (when) => {
      await connected();
      await rules([["read", "allow"]]);
      const [allowed] = await changes();
      await ack(allowed!.changeId, 2);
      const ask = async () =>
        expect([
          (
            await rules([
              ["read", "off"],
              ["write", "allow"],
            ])
          ).status,
        ]).toEqual([200]);
      if (when !== "asked before the new helper called") await ask();
      if (when === "on its way") await changes();
      await enrol("helper-2");
      if (when === "asked before the new helper called") await ask();
      const carried = await changes();
      expect(carried.map((c) => c.change)).toEqual([{ kind: "rules", service: "cn-a", rules: [{ tool: "read", mode: "off" }] }]);
      await ack(carried[0]!.changeId, carried[0]!.version);
      const { tools } = await ok(owner, "GET", `${W1}/connections/cn-a`);
      expect(tools.map((t: any) => [t.mode, t.pending ?? false])).toEqual([
        ["off", false],
        ["off", false],
      ]);
      expect(await changes()).toEqual([]);
    },
  );

  const offThenEnrolAgain = async () => {
    await connected();
    await rules([["read", "allow"]]);
    const [allowed] = await changes();
    await ack(allowed!.changeId, 2);
    const first = helper;
    expect((await rules([["read", "off"]])).status).toBe(200);
    await enrol("helper-2");
    return first;
  };
  const off = { kind: "rules", service: "cn-a", rules: [{ tool: "read", mode: "off" }] };

  it("has the new helper in force, and the old one refused, after a crash right after its first call is saved", async () => {
    const first = await offThenEnrolAgain();
    disk.fails = (to) => to.endsWith(join("revoked", "helper-1"));
    expect((await call(helper, "GET", "/v1/helper/changes")).status).not.toBe(200);
    disk.fails = undefined;
    expect((await call(first, "GET", "/v1/helper/changes")).status).toBe(401);
    expect((await changes()).map((c) => c.change)).toEqual([off]);
    expect(
      createHelperStore(dir)
        .active()
        .map((r) => r.helperId),
    ).toEqual(["helper-2"]);
  });

  it("takes an Off for a connection it could not yet move to the new helper", async () => {
    await connected();
    await rules([["read", "allow"]]);
    const [allowed] = await changes();
    await ack(allowed!.changeId, 2);
    await enrol("helper-2");
    disk.fails = (to) => to.endsWith(join("connections", "w1", "state.json"));
    await call(helper, "GET", "/v1/helper/changes");
    disk.fails = undefined;
    expect((await connection()).protection.reasons).not.toContain("helper-not-set-up");
    expect((await rules([["read", "off"]])).status).toBe(200);
    expect((await ok(owner, "GET", `${W1}/connections/cn-a`)).tools[0]).toMatchObject({ name: "read", pending: true });
    expect((await changes()).map((c) => c.change)).toEqual([off]);
  });

  it("delivers although marking the replaced helper as revoked failed", async () => {
    await connected();
    await enrol("helper-2");
    expect((await rules([["read", "off"]])).status).toBe(200);
    disk.fails = (to) => to.includes(join("helpers", "revoked"));
    await call(helper, "GET", "/v1/helper/changes");
    expect((await changes()).map((c) => c.change)).toEqual([off]);
  });

  it("does not ask again for a key that waits for a connection not yet moved", async () => {
    await enrol();
    expect((await create()).status).toBe(200);
    await enrol("helper-2");
    disk.fails = (to) => to.endsWith(join("connections", "w1", "state.json"));
    await call(helper, "GET", "/v1/helper/changes");
    disk.fails = undefined;
    await ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId: "ch-b", fingerprint, sealed: "v1.AGAIN" });
    expect((await changes()).map((c) => c.change.kind)).toEqual(["key"]);
    expect(await connection()).not.toHaveProperty("failure");
  });

  it("delivers an Off after a crash before the first call was saved and one more enrolment", async () => {
    await offThenEnrolAgain();
    const putsHelper2InForce = (to: string, from: string) => to.endsWith(join("records", "helper-2")) && !readFileSync(from, "utf8").includes('"unheard"');
    disk.fails = putsHelper2InForce;
    expect((await call(helper, "GET", "/v1/helper/changes")).status).not.toBe(200);
    disk.fails = undefined;
    await enrol("helper-3");
    expect((await changes()).map((c) => c.change)).toEqual([off]);
  });

  it("delivers an Off asked of an enrolment that was replaced before it ever called", async () => {
    await connected();
    await enrol("helper-2");
    createHelperStore(dir).revoke("helper-1");
    expect((await create({ id: "cn-b", changeId: "ch-b" })).status).toBe(200);
    expect((await call(owner, "PUT", `${W1}/connections/cn-b/rules`, { rules: [{ tool: "read", mode: "off" }] })).status).toBe(200);
    await enrol("helper-3");
    expect((await changes()).map((c) => c.change)).toContainEqual({ ...off, service: "cn-b" });
  });

  it("sends only the disconnect for a service removed while its Off was on the way", async () => {
    await connected();
    await rules([["read", "off"]]);
    await changes();
    await remove();
    await enrol("helper-2");
    const sent = await changes();
    expect(sent.map((c) => c.change.kind)).toEqual(["disconnect"]);
    await ack(sent[0]!.changeId, sent[0]!.version);
    expect(await changes()).toEqual([]);
  });

  it("asks for the key again once a file that was unreadable shows a connection the computer did not report", async () => {
    const repair = await enrolledWhileUnreadable();
    await report([]);
    await repair();
    await report([]);
    expect(await connection()).toMatchObject({ state: "key_failed", failure: { message: "Enter the key again to use it." } });
  });

  it("says removed for a service disconnected on the computer while its file was unreadable", async () => {
    const repair = await enrolledWhileUnreadable();
    await ok(helper, "PUT", "/v1/helper/status", {
      version: 0,
      waiting: [],
      localDisconnects: [{ user: "alpha", service: "cn-a", at: 1 }],
      services: [],
    });
    await repair();
    await changes();
    expect(await connection()).toMatchObject({ state: "key_failed", failure: { message: expect.stringContaining("Removed on the computer") } });
  });

  it("disconnects a connection whose file became readable before the helper called again", async () => {
    const repair = await enrolledWhileUnreadable();
    await report([{ user: "alpha", service: "cn-a" }]);
    await repair();
    await remove();
    expect(await connection()).toMatchObject({ state: "disconnecting" });
    expect((await changes()).map((c) => c.change.kind)).toEqual(["disconnect"]);
  });

  it("keeps a connection the computer still holds manageable, also with more agents listed", async () => {
    await again({ wolves: [{ user: "alpha", wolfIds: ["w1", "w9"] }] });
    await report([{ user: "alpha", service: "cn-a" }]);
    expect(await connection()).toMatchObject({ state: "connected" });
    expect(await remove()).not.toHaveProperty("failure");
    expect((await changes()).map((c) => c.change.kind)).toEqual(["disconnect"]);
  });

  it("keeps the key of a connection whose file cannot be read while enrolling again, and takes it over later", async () => {
    await connected();
    const file = join(dir, "connections", "w1", "state.json");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, "{");
    await restart();
    await enrol("helper-2");
    await changes();
    await report([{ user: "alpha", service: "cn-a" }]);
    writeFileSync(file, text);
    await restart();
    expect(await changes()).toEqual([]);
    expect(await connection()).toMatchObject({ state: "connected" });
    await remove();
    expect((await changes()).map((c) => c.change.kind)).toEqual(["disconnect"]);
  });

  it("asks for the key again where the computer no longer holds it", async () => {
    await again();
    await report([]);
    expect(await connection()).toMatchObject({ state: "key_failed" });
  });

  it.each([
    ["the Linux user is no longer listed", async () => ({ wolves: [{ user: "beta", wolfIds: ["w1"] }] })],
    ["the helper has another key", async () => ({ publicKey: await keyPair() })],
  ])("leaves a connection as possibly still held when %s", async (_case, over) => {
    await again(await over());
    expect(await remove()).toMatchObject({ failure: { reason: "revoke_failed" } });
  });

  it("does not move a connection to a helper on another computer", async () => {
    await connected();
    const first = helper;
    await enrol("helper-2", { hostId: "h2" });
    expect(await changes()).toEqual([]);
    await remove();
    expect(await changes()).toEqual([]);
    helper = first;
    expect(await ok(helper, "GET", "/v1/helper/changes")).toMatchObject({ changes: [{}] });
  });
});

describe("changes for a helper", () => {
  it("refuses a connection for the helper where none is enrolled, and shows none", async () => {
    expect((await create()).status).toBe(409);
    expect((await ok(owner, "GET", `${W1}/connections`)).helper).toBeUndefined();
  });

  it("signs a key exactly as it was sealed, tells the wolf nothing of it, and connects only when the helper says applied", async () => {
    await enrol();
    expect((await create()).status).toBe(200);
    expect((await ok(owner, "GET", `${W1}/connections`)).helper).toMatchObject({ hostId: "h1", user: "alpha", publicKey, fingerprint });
    expect((await ok(w1, "GET", `${W1}/connection-rules`)).connections).toEqual([]);
    expect((await ok(w1, "GET", `${W1}/connection-changes`)).changes).toEqual([]);
    expect(await changes()).toMatchObject([
      {
        hostId: "h1",
        helperId: "helper-1",
        user: "alpha",
        wolves: ["w1"],
        version: 1,
        changeId: "ch-a",
        change: { kind: "key", service: "cn-a", serviceKind: "other", address: "https://tools.example.com/mcp", header: "Authorization" },
      },
    ]);
    await ack("ch-a", 1, "waiting");
    expect(await connection()).toMatchObject({ state: "waiting", waiting: true, runsOn: "helper" });
    expect((await connection()).keyCode).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
    await ack("ch-a", 1);
    expect(await connection()).toMatchObject({ state: "connected", keyPending: false });
  });

  it("has one change under way, repeats it unchanged until it is answered, and moves the version by that answer alone", async () => {
    await connected();
    expect((await rules([["read", "allow"]])).status).toBe(200);
    const first = await ok(helper, "GET", "/v1/helper/changes");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect(await ok(helper, "GET", "/v1/helper/changes")).toEqual(first);
    await ack("ch-unknown", 99);
    expect(createHelperStore(dir).read("helper-1")!.version).toBe(1);
    await ack(JSON.parse(first.changes[0].statement).changeId, 99, "waiting");
    const [next, ...rest] = await changes();
    expect([next!.version, next!.change.kind, rest.length]).toEqual([3, "disconnect", 0]);
    expect(next!.expiresAt - next!.issuedAt).toBe(24 * 60 * 60_000);
    await ack(next!.changeId, 3);
    expect((await ok(owner, "GET", `${W1}/connections`)).connections).toEqual([]);
  });

  it("signs the narrowing part of one change as a change of its own, and applies each when acknowledged", async () => {
    await connected();
    await rules([["read", "allow"]]);
    const [grant] = await changes();
    expect(grant!.expiresAt - grant!.issuedAt).toBeLessThanOrEqual(24 * 60 * 60_000);
    expect(grant!.expiresAt - grant!.issuedAt).toBeGreaterThan(23 * 60 * 60_000);
    await ack(grant!.changeId, 2);
    expect(
      (
        await rules([
          ["read", "off"],
          ["write", "allow"],
        ])
      ).status,
    ).toBe(200);
    const [off] = await changes();
    expect([off!.change, off!.version]).toEqual([{ kind: "rules", service: "cn-a", rules: [{ tool: "read", mode: "off" }] }, 3]);
    await ack(off!.changeId, 3);
    const [on] = await changes();
    expect([on!.change, on!.version]).toEqual([{ kind: "rules", service: "cn-a", rules: [{ tool: "write", mode: "allow", definition: HASH }] }, 4]);
    const tools = (await ok(owner, "GET", `${W1}/connections/cn-a`)).tools;
    expect(tools.map((t: any) => [t.name, t.mode])).toEqual([
      ["read", "off"],
      ["write", "off"],
    ]);
  });

  it("says the helper is not reporting with no status or an old one, and gives no reason after a fresh one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    // The hub must start under the faked clock to follow it.
    await hub.close();
    hub = await createHubServer({ dataDir: dir, port: 0 });
    await connected();
    const silent = { state: "not-protected", reasons: ["helper-not-reporting"] };
    expect((await connection()).protection).toEqual(silent);
    await ok(helper, "PUT", "/v1/helper/status", { version: 1, waiting: [], localDisconnects: [], services: [] });
    expect((await connection()).protection).toEqual({ state: "not-protected", reasons: [] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await connection()).protection).toEqual(silent);
  });

  it("flags a helper whose version went back", async () => {
    await connected();
    const status = (version: number) => ok(helper, "PUT", "/v1/helper/status", { version, waiting: [], localDisconnects: [], services: [] });
    await status(1);
    await status(0);
    expect((await connection()).protection).toEqual({ state: "not-protected", reasons: ["helper-version-went-back"] });
  });

  it("signs a disconnect for what the helper holds of a wolf that was retired", async () => {
    await connected();
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
    await ok({ ...owner, "If-Match": tag }, "POST", "/v1/wolves/w1/retire", {});
    expect((await changes()).map((c) => [c.version, c.change])).toEqual([[2, { kind: "disconnect", service: "cn-a" }]]);
  });

  const status = (over: object) => ok(helper, "PUT", "/v1/helper/status", { version: 1, waiting: [], localDisconnects: [], services: [], ...over });
  const removed = () => ok(owner, "DELETE", `${W1}/connections/cn-a`);

  it("says that the computer may still hold the key when the helper can no longer be told", async () => {
    await connected();
    createHelperStore(dir).revoke("helper-1");
    const first = (await removed()).connection;
    expect(first).toMatchObject({ state: "disconnecting", failure: { reason: "revoke_failed" } });
    expect(first.failure.message).toContain("confirm disconnect alpha cn-a");
    expect((await connection()).state).toBe("disconnecting");
    await removed();
    expect((await ok(owner, "GET", `${W1}/connections`)).connections).toEqual([]);
  });

  it("counts a removal made on the computer once, keeps a note of it and leaves a later connection alone", async () => {
    await connected();
    const gone = { localDisconnects: [{ user: "alpha", service: "cn-a", at: 1 }] };
    await status({});
    await status(gone);
    expect(await connection()).toMatchObject({ state: "key_failed", failure: { message: expect.stringContaining("Removed on the computer") } });
    await removed();
    expect((await create({ changeId: "ch-b" })).status).toBe(200);
    await status(gone);
    expect((await connection()).state).toBe("waiting");
  });

  it("gives a new helper the pack's blocks at once, leaving out and naming one it cannot take", async () => {
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
    const serviceBlocks = [{ service: "https://tools.example.com." }, { service: "posthog" }];
    await ok({ ...owner, "If-Match": tag }, "PATCH", "/v1/pack", { patch: { serviceBlocks } });
    await enrol();
    expect((await changes()).map((c) => c.change)).toEqual([{ kind: "blocks", blocks: [{ service: "posthog" }] }]);
    expect((await create()).status).toBe(200);
    expect((await connection()).protection.reasons).toContain("helper-block-not-taken");
  });

  it("goes on delivering while pack.yaml cannot be read, and logs it", async () => {
    await enrol();
    expect((await create()).status).toBe(200);
    const logged = vi.spyOn(console, "error");
    onTestFinished(() => logged.mockRestore());
    writeFileSync(join(dir, "pack", "pack.yaml"), "{");
    expect((await changes()).map((c) => c.change.kind)).toEqual(["key"]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("pack.yaml"));
  });

  it("hands out the token although the blocks cannot be stored once the code is used up", async () => {
    let failed = false;
    disk.fails = (to) => to.endsWith(join("records", "helper-1")) && existsSync(to) && (failed = true);
    await enrol();
    disk.fails = undefined;
    expect(failed).toBe(true);
    expect(await changes()).toEqual([]);
  });

  it("takes no agent for removed while pack.yaml cannot be read at start", async () => {
    await connected();
    writeFileSync(join(dir, "pack", "pack.yaml"), "{");
    await hub.close();
    hub = await createHubServer({ dataDir: dir, port: 0 });
    expect(await changes()).toEqual([]);
  });

  it("does not mark a helper as gone back for good over a status that an answer overtook", async () => {
    await connected();
    await status({ version: 0 });
    expect((await connection()).protection.reasons).toContain("helper-version-went-back");
    await status({ version: 1 });
    expect((await connection()).protection.reasons).not.toContain("helper-version-went-back");
    expect((await rules([["read", "allow"]])).status).toBe(200);
  });

  it("clears its rules when a key moves to an approved private origin, as the helper does", async () => {
    await connected();
    await rules([["read", "allow"]]);
    const [grant] = await changes();
    await ack(grant!.changeId, 2);
    await ok(owner, "PUT", `${W1}/connections/cn-a/key`, { fingerprint, changeId: "ch-key2", sealed: "v1.OTHER", privateOrigin: "https://tools.example.com" });
    await changes();
    await ack("ch-key2", 3);
    const tools = (await ok(owner, "GET", `${W1}/connections/cn-a`)).tools;
    expect(tools.map((t: any) => t.mode)).toEqual(["off", "off"]);
  });

  it("keeps why the last tool list could not be read, with the tools it had, until a list arrives", async () => {
    await connected();
    await ok(helper, "PUT", "/v1/helper/catalogue", { user: "alpha", service: "cn-a", failed: "too_large" });
    expect(await connection()).toMatchObject({ catalogueFailed: "too_large" });
    expect((await ok(owner, "GET", `${W1}/connections/cn-a`)).total).toBe(2);
    await publish(["read"]);
    expect(await connection()).not.toHaveProperty("catalogueFailed");
  });

  it("forgets why a tool list could not be read once a new key applies or the key is gone", async () => {
    await connected();
    const failed = () => ok(helper, "PUT", "/v1/helper/catalogue", { user: "alpha", service: "cn-a", failed: "not_reachable" });
    await failed();
    await ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId: "ch-k", fingerprint, sealed: "v1.OTHER" });
    await changes();
    await ack("ch-k", 2);
    expect(await connection()).not.toHaveProperty("catalogueFailed");
    await failed();
    const report = (localDisconnects: object[]) => ok(helper, "PUT", "/v1/helper/status", { version: 2, waiting: [], localDisconnects, services: [] });
    await report([]);
    await report([{ user: "alpha", service: "cn-a", at: 1 }]);
    expect(await connection()).toMatchObject({ state: "key_failed" });
    expect(await connection()).not.toHaveProperty("catalogueFailed");
  });

  it("does not show a refused Off on a connection added again after its disconnect", async () => {
    await connected();
    await rules([["read", "allow"]]);
    const [allowed] = await changes();
    await ack(allowed!.changeId, 2);
    await rules([["read", "off"]]);
    const [off] = await changes();
    await ack(off!.changeId, 2, "refused", { code: "other-wolves" });
    expect(await connection()).toMatchObject({ helperRefusal: "other-wolves" });
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    const [disconnect] = await changes();
    await ack(disconnect!.changeId, 3);
    expect((await create({ changeId: "ch-again" })).status).toBe(200);
    expect(await connection()).not.toHaveProperty("helperRefusal");
  });

  it("refuses a tool listed twice in one change of rules", async () => {
    await connected();
    expect(
      (
        await rules([
          ["read", "allow"],
          ["read", "off"],
        ])
      ).status,
    ).toBe(400);
  });

  it("keeps the list usable when one helper's record cannot be read", async () => {
    await connected();
    writeFileSync(join(dir, "helpers", "records", "helper-1"), "{");
    expect((await connection()).protection).toEqual({ state: "not-protected", reasons: ["helper-record-unreadable"] });
  });

  it("refuses a new enrolment while a helper's record cannot be read, until that helper is revoked", async () => {
    await connected();
    writeFileSync(join(dir, "helpers", "records", "helper-1"), "{");
    const refused = await call({}, "POST", "/v1/helper/enrol", enrolBody(newCode(), "helper-2"));
    expect([refused.status, refused.body.error.message]).toEqual([409, expect.stringContaining("hubd helper revoke helper-1")]);
    createHelperStore(dir).revoke("helper-1");
    await ok({}, "POST", "/v1/helper/enrol", enrolBody(newCode(), "helper-2"));
  });

  it("signs nothing once the hub's key has been replaced", async () => {
    await connected();
    const file = join(dir, "auth", "helper-signing-key.json");
    const before = readFileSync(file, "utf8");
    rmSync(file);
    expect((await rules([["read", "allow"]])).status).toBe(409);
    newHelperKey(dir);
    expect(readFileSync(file, "utf8")).not.toBe(before);
    expect((await rules([["read", "allow"]])).status).toBe(409);
  });
});

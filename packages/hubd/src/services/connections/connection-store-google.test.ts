import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AckConnectionChangeBody, NewConnection } from "@wolfpack/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConnectionStore, type ConnectionStore } from "./connection-store.js";

const URL_DRAFT_MOVE = "https://www.googleapis.com/?gmail=draft&calendar=move";
const HASH = "sha256:0123456789abcdef";
const TOOLS = ["search_messages", "create_draft", "list_events", "add_event", "invite_people", "delete_event", "constructor"];
const SEEDED = ["add_event", "create_draft", "list_events", "search_messages"];

let dir = "";
let store: ConnectionStore;
let next = 0;
const changeId = () => `ch-${++next}`;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-gstore-"));
  store = createConnectionStore(dir, Date.now, undefined, { google: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const google = (extra: Record<string, unknown> = {}) =>
  ({ id: "cn-g", changeId: changeId(), auth: "oauth", service: "google", name: "Google", url: URL_DRAFT_MOVE, ...extra }) as NewConnection;
const publish = (wolf = "w1", id = "cn-g") =>
  store.publish(wolf, id, {
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: TOOLS.map((name) => ({ name, hash: HASH, description: "d", hints: {}, schemaBytes: 2 })),
  });
const allowed = () =>
  store
    .rules("w1", false, { google: true })[0]!
    .allow.map((r) => r.tool)
    .sort();
const allOff = () =>
  store.putRules(
    "w1",
    "cn-g",
    TOOLS.map((tool) => ({ tool, mode: "off" })),
  );
const signIn = (wolf: string, result: AckConnectionChangeBody = { ok: true }) => {
  const [start] = store.changes(wolf, { google: true });
  const attempt = start!.changeId;
  const offer = { authorizeUrl: "https://accounts.google.com/a", issuer: "https://accounts.google.com", tokenOrigin: "https://oauth2.googleapis.com" };
  store.ack(wolf, attempt, { ok: true, signIn: { ...offer, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
  store.registerKey(wolf, "A".repeat(43), "0".repeat(16));
  const finish = changeId();
  store.finishSignIn(wolf, "cn-g", { attemptId: attempt, changeId: finish, fingerprint: "0".repeat(16), sealed: "v1.x" });
  const served = store.changes(wolf, { google: true });
  store.ack(wolf, finish, result);
  return served[0]!;
};
const connect = (wolf: string) => {
  store.create(wolf, google());
  return signIn(wolf);
};
const served = (wolf: string) => store.changes(wolf, { google: true });

describe("a Google connection in the hub store", () => {
  it("is refused without the google option, with the wrong shape, or with another address under the google service", () => {
    expect(() => createConnectionStore(dir).create("w1", google())).toThrow("Google");
    expect(() => store.create("w1", google({ service: "other" }))).toThrow("Google");
    expect(() => store.create("w1", google({ url: "https://tools.example.com/mcp" }))).toThrow("Google");
    expect(() => store.create("w1", google({ auth: "key", keyHeader: "Authorization", fingerprint: "0".repeat(16), sealed: "v1.x" }))).toThrow("Google");
    expect(store.list("w1").connections).toEqual([]);
  });

  it("is one per wolf, counting one still disconnecting", () => {
    store.create("w1", google());
    expect(() => store.create("w1", google({ id: "cn-h" }))).toThrow("already");
    store.disconnect("w1", "cn-g");
    expect(() => store.create("w1", google({ id: "cn-h" }))).toThrow("already");
  });

  it("shows the Gmail tools as blocked for a pack block on Gmail's address", () => {
    connect("w1");
    publish();
    const detail = store.detail("w1", "cn-g", [{ service: "https://gmail.googleapis.com" }], { limit: 50 });
    const blocked = detail.tools.filter((t) => t.status === "blocked").map((t) => t.name);
    expect(blocked).toEqual(["search_messages", "create_draft"]);
  });

  it("allows the starting tools on the first list only, and shows no trace of that", () => {
    store.create("w1", google());
    publish();
    expect(allowed()).toEqual(SEEDED);
    allOff();
    publish();
    expect(allowed()).toEqual([]);
    expect(JSON.stringify([store.list("w1"), store.detail("w1", "cn-g", [], { limit: 50 }), store.rules("w1", false, { google: true })])).not.toContain("seed");
  });

  it("does not seed after the owner changed rules before the first list", () => {
    store.create("w1", google());
    allOff();
    publish();
    expect(allowed()).toEqual([]);
  });

  it("does not seed after a sign-out and a new sign-in, or after the wolf's key changed", () => {
    store.create("w1", google());
    store.registerKey("w1", "B".repeat(43), "1".repeat(16));
    store.registerKey("w1", "C".repeat(43), "2".repeat(16));
    publish();
    expect(allowed()).toEqual([]);
    store.create("w2", google());
    store.signOut("w2", "cn-g");
    store.startSignIn("w2", "cn-g", { changeId: changeId() });
    publish("w2");
    expect(store.rules("w2", false, { google: true })[0]!.allow).toEqual([]);
  });

  it("starts invite_people on ask first, and lets the owner switch that off and on", () => {
    store.create("w1", google());
    publish();
    const asked = () => (store.rules("w1", true, { google: true })[0]!.ask ?? []).map((r) => r.tool);
    expect(asked()).toEqual(["invite_people"]);
    store.putRules("w1", "cn-g", [{ tool: "invite_people", mode: "off", hash: HASH }]);
    publish();
    expect(asked()).toEqual([]);
    store.putRules("w1", "cn-g", [{ tool: "invite_people", mode: "ask", hash: HASH }]);
    expect(asked()).toEqual(["invite_people"]);
  });

  it.each(["invite_people", "delete_event"])("cannot allow %s, but can set it to ask first", (tool) => {
    store.create("w1", google());
    publish();
    expect(() => store.putRules("w1", "cn-g", [{ tool, mode: "allow", hash: HASH }])).toThrow("never be allowed");
    expect(allowed()).toEqual(SEEDED);
    store.putRules("w1", "cn-g", [{ tool, mode: "ask", hash: HASH }]);
    expect(store.rules("w1", true, { google: true })[0]!.ask!.map((r) => r.tool)).toContain(tool);
  });

  it("revokes and says nobody else uses Google when the wolf is alone", () => {
    expect(connect("w1")).toMatchObject({ kind: "sign_in_finish", othersUseGoogle: false });
    expect(store.list("w1").connections[0]!.googleShared).toBeUndefined();
    store.signOut("w1", "cn-g");
    expect(served("w1")).toMatchObject([{ kind: "sign_out", revoke: true }]);
    store.disconnect("w1", "cn-g");
    expect(served("w1")).toMatchObject([{ kind: "disconnect", revoke: true }]);
  });

  it("does not revoke while another wolf uses Google, unless the owner asked a disconnect to", () => {
    connect("w2");
    expect(connect("w1")).toMatchObject({ othersUseGoogle: true });
    expect(store.list("w1").connections[0]!.googleShared).toBe(true);
    store.signOut("w1", "cn-g");
    expect(served("w1")).toMatchObject([{ kind: "sign_out", revoke: false }]);
    store.disconnect("w1", "cn-g");
    expect(served("w1")).toMatchObject([{ kind: "disconnect", revoke: false }]);
    store.disconnect("w2", "cn-g", { revokeAll: true });
    expect(served("w2")).toMatchObject([{ kind: "disconnect", revoke: true }]);
  });

  it("decides revoke when the disconnect is served, so a wolf that joined since is counted", () => {
    connect("w1");
    store.disconnect("w1", "cn-g");
    store.create("w2", google());
    expect(served("w1")).toMatchObject([{ revoke: false }]);
  });

  it("stops counting a wolf once it is off and has confirmed the sign-out", () => {
    connect("w2");
    connect("w1");
    store.signOut("w2", "cn-g");
    expect(store.list("w1").connections[0]!.googleShared).toBe(true);
    store.ack("w2", served("w2")[0]!.changeId, { ok: true });
    expect(store.list("w1").connections[0]!.googleShared).toBeUndefined();
  });

  it("is left out of the changes and rules of a wolfd that does not ask for Google, and nothing else gains a field", () => {
    store.create("w1", google());
    store.create("w1", google({ id: "cn-o", service: "other", url: "https://tools.example.com/mcp" }));
    expect(store.changes("w1").map((c) => c.connectionId)).toEqual(["cn-o"]);
    expect(store.rules("w1", false).map((c) => c.id)).toEqual(["cn-o"]);
    store.signOut("w1", "cn-o");
    expect(served("w1").find((c) => c.connectionId === "cn-o")).not.toHaveProperty("revoke");
  });

  it("keeps the permissions a refused sign-in reported", () => {
    const permissions = { requested: ["https://www.googleapis.com/auth/gmail.compose"], granted: [] };
    store.create("w1", google());
    signIn("w1", { ok: false, reason: "wrong_permissions", permissions });
    expect(store.list("w1").connections[0]!.failure).toMatchObject({ reason: "wrong_permissions", permissions });
  });
});

import { describe, expect, it } from "vitest";
import { ConnectionSchema, CreateConnectionBodySchema } from "./connections.js";
import { HelperAskBodySchema, HelperCatalogueBodySchema, helperAskDigestText, HelperDeliveryResponseSchema, HelperStatusBodySchema } from "./helper-link.js";
import { HelperAskReplySchema } from "./helper-socket.js";
import { canonicalJson, helperKeySealContext, signedText, StatementSchema } from "./helper.js";

describe("the helper's statement", () => {
  it("has the bytes of the fixed example: keys sorted, no spaces, absent members left out", () => {
    const statement = StatementSchema.parse({
      format: 1,
      hostId: "host-1",
      helperId: "helper-1",
      user: "alpha",
      wolves: ["w-1", "w-2"],
      version: 1,
      changeId: "ch-1",
      deviceId: "dv-1",
      issuedAt: 1900000000000,
      expiresAt: 1900000600000,
      change: { kind: "disconnect", service: "cn-1" },
    });
    expect(signedText(canonicalJson(statement))).toBe(
      'wolfpack-helper-statement-v1\n{"change":{"kind":"disconnect","service":"cn-1"},"changeId":"ch-1","deviceId":"dv-1","expiresAt":1900000600000,"format":1,"helperId":"helper-1","hostId":"host-1","issuedAt":1900000000000,"user":"alpha","version":1,"wolves":["w-1","w-2"]}',
    );
    expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}');
  });
});

describe("an approval's digest text", () => {
  it("has the bytes of the fixed example", () => {
    const text = helperAskDigestText({
      id: "ask-1",
      expiresAt: 1900086400000,
      user: "alpha",
      service: "cn-1",
      tool: "send",
      definition: "d".repeat(16),
      argsJson: '{"to":"x"}',
      address: "https://a.example/mcp",
      keyGeneration: "a".repeat(64),
    });
    expect(text).toBe(
      `{"address":"https://a.example/mcp","argsJson":"{\\"to\\":\\"x\\"}","definition":"dddddddddddddddd","expiresAt":1900086400000,"id":"ask-1","keyGeneration":"${"a".repeat(64)}","service":"cn-1","tool":"send","user":"alpha"}`,
    );
  });
});

describe("a delivery to the helper", () => {
  it("holds one change of the largest size, and is bounded in bytes", () => {
    const change = { statement: '"'.repeat(1024 * 1024), signature: "s".repeat(128), sealed: '"'.repeat(8192) };
    const delivery = (count: number) => ({ changes: Array(count).fill(change), declined: [] });
    expect(HelperDeliveryResponseSchema.safeParse(delivery(1)).success).toBe(true);
    expect(HelperDeliveryResponseSchema.safeParse(delivery(2)).success).toBe(false);
  });
});

describe("a report of the helper", () => {
  it("says the service answered with an error only for a call that is done", () => {
    const ask = {
      id: "ask-1",
      user: "alpha",
      service: "cn-1",
      tool: "send",
      definition: "d".repeat(16),
      argsJson: "{}",
      address: "https://a.example/mcp",
      keyGeneration: "a".repeat(64),
      filedAt: 1900000000000,
      expiresAt: 1900086400000,
    };
    expect(HelperAskBodySchema.parse({ ...ask, state: "done", serviceError: true }).serviceError).toBe(true);
    expect(HelperAskBodySchema.safeParse({ ...ask, state: "unknown", serviceError: false }).success).toBe(false);
  });

  it("keeps tools out of the status, and holds a catalogue to its bound in bytes", () => {
    const status = { version: 1, waiting: [], localDisconnects: [], services: [{ user: "alpha", service: "cn-1" }] };
    expect(HelperStatusBodySchema.safeParse(status).success).toBe(true);
    expect(HelperStatusBodySchema.safeParse({ ...status, services: [{ user: "alpha", service: "cn-1", tools: [] }] }).success).toBe(false);
    const tool = { name: "read", description: "\u0001".repeat(1000), hints: {}, hash: "h".repeat(16), schemaBytes: 2 };
    const catalogue = (count: number) => ({ user: "alpha", service: "cn-1", capturedAt: "2026-12-31T10:00:00.000Z", tools: Array(count).fill(tool) });
    expect(HelperCatalogueBodySchema.safeParse(catalogue(200)).success).toBe(true);
    expect(HelperCatalogueBodySchema.safeParse(catalogue(300)).success).toBe(false);
  });
});

describe("an answer on the wolf's socket", () => {
  it("keeps the service's error on a done call without its result, and on no other", () => {
    const reply = { ok: true, id: "ask-1", serviceError: true };
    expect(HelperAskReplySchema.parse({ ...reply, state: "done" })).toHaveProperty("serviceError", true);
    expect(HelperAskReplySchema.safeParse({ ...reply, state: "unknown" }).success).toBe(false);
  });
});

describe("a connection record", () => {
  const stored = {
    id: "cn-1",
    wolf: "w-1",
    service: "posthog",
    name: "PostHog",
    url: "https://mcp.posthog.com/mcp",
    auth: "key",
    keyHeader: "Authorization",
    state: "connected",
    keyPending: false,
    updatedAt: "2026-12-30T10:00:00.000Z",
  };

  it("parses as stored today and with what the helper adds", () => {
    expect(ConnectionSchema.parse(stored)).toEqual(stored);
    const added = {
      runsOn: "helper",
      waiting: true,
      keyCode: "0a1b-2c3d-4e5f-6071",
      protection: { state: "not-protected", reasons: ["ubuntu"] },
      readableByWolf: true,
      helperRefusal: "superseded",
    };
    expect(ConnectionSchema.parse({ ...stored, ...added })).toEqual({ ...stored, ...added });
  });

  it("is created for the helper only under an id the helper accepts as a service", () => {
    const create = {
      service: "posthog",
      name: "PostHog",
      url: "https://mcp.posthog.com/mcp",
      fingerprint: "0".repeat(16),
      changeId: "ch-1",
      sealed: "v1.AAAA",
    };
    const accepted = (id: string, runsOn?: "helper") => CreateConnectionBodySchema.safeParse({ ...create, id, runsOn }).success;
    expect([accepted("cn-a1", "helper"), accepted("cn-A1", "helper"), accepted(`cn-${"a".repeat(62)}`, "helper")]).toEqual([true, false, false]);
    expect(accepted("cn-A1")).toBe(true);
  });
});

describe("the seal of a key for the helper", () => {
  it("binds the key to the fixed example's context", () => {
    const context = helperKeySealContext({
      hostId: "host-1",
      user: "alpha",
      changeId: "ch-1",
      service: "cn-1",
      serviceKind: "posthog",
      address: "http://10.0.0.5:8000/mcp",
      header: "Authorization",
      privateOrigin: "http://10.0.0.5:8000",
      movedFromWolf: true,
    });
    expect(context).toEqual({
      hostId: "host-1",
      cmdId: "ch-1",
      slot: '["helper_key","alpha","cn-1","posthog","http://10.0.0.5:8000/mcp","Authorization","http://10.0.0.5:8000",true]',
    });
  });
});

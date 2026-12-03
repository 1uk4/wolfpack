import { describe, expect, it } from "vitest";
import { ConflictCardSchema, OutboxItemSchema, compareOutbox, idempotencyKeyOf } from "./outbox.js";

const base = { id: "ob-1", enqueuedAt: "2026-12-01T10:00:00.000Z", seq: 1 };
const items = [
  { ...base, type: "work", method: "PATCH", path: "/v1/work/w1", ifMatch: 'aaaaaaaa.3', body: { note: "n" } },
  { ...base, type: "record", method: "POST", path: "/v1/work/w1/record", ifMatch: 'aaaaaaaa.3', body: { lines: [] } },
  { ...base, type: "activity", method: "POST", path: "/v1/activity", body: {} },
  { ...base, type: "contribution", method: "POST", path: "/v1/contributions", body: { denTopicId: "t", change: "create" } },
];

describe("outbox item", () => {
  it("accepts work, record, activity and contribution items", () => {
    for (const i of items) expect(OutboxItemSchema.safeParse(i).success, i.type).toBe(true);
  });

  it("a contribution item carries the typed queued body: a partial write is queued, an unknown field or a wrong type is not", () => {
    const c = items[3]!;
    expect(OutboxItemSchema.safeParse({ ...c, body: { denTopicId: "t" } }).success).toBe(true); // incomplete: the hub rejects it, typed, and it is dead-lettered
    expect(OutboxItemSchema.safeParse({ ...c, body: { denTopicId: "t", extra: 1 } }).success).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...c, body: { denTopicId: 7 } }).success).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...c, body: "text" }).success).toBe(false);
  });

  it("cannot represent settings or secrets", () => {
    expect(OutboxItemSchema.safeParse({ ...base, type: "settings", method: "PATCH", path: "/v1/settings", body: {} }).success).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...base, type: "secret", method: "POST", path: "/v1/machines/m1/keys", body: {} }).success).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...items[0], path: "/v1/settings" }).success).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...items[3], path: "/v1/tokens" }).success).toBe(false);
  });

  it("requires If-Match on a record append and uses the id as the Idempotency-Key", () => {
    const { ifMatch: _drop, ...noMatch } = items[1] as Record<string, unknown>;
    expect(OutboxItemSchema.safeParse(noMatch).success).toBe(false);
    expect(idempotencyKeyOf(items[0] as { id: string })).toBe("ob-1");
  });

  it("checks method and path against the v1 route table", () => {
    const ok = (i: object) => OutboxItemSchema.safeParse({ ...items[0], ...i }).success;
    expect(ok({ method: "PUT", path: "/v1/work/w1/hold" })).toBe(true);
    expect(ok({ method: "DELETE", path: "/v1/work/w1/hold" })).toBe(true);
    expect(ok({ method: "POST", path: "/v1/work", ifMatch: undefined })).toBe(true);
    expect(ok({ method: "PATCH", path: "/v1/work", ifMatch: undefined })).toBe(true);
    expect(ok({ path: "/v1/work/requests" })).toBe(false);
    expect(ok({ method: "DELETE", path: "/v1/work/requests" })).toBe(false);
    expect(ok({ path: "/v1/work/../settings" })).toBe(false);
    expect(ok({ path: "/v1/work/.." })).toBe(false);
    expect(ok({ method: "POST", path: "/v1/work/w1" })).toBe(false);
    expect(ok({ method: "PUT", path: "/v1/work/w1" })).toBe(false);
    expect(OutboxItemSchema.safeParse({ ...items[1], path: "/v1/work/requests/record" }).success).toBe(false);
  });

  it("requires ifMatch on a write to an existing item and forbids it on a create", () => {
    const ok = (i: object) => OutboxItemSchema.safeParse({ ...items[0], ...i }).success;
    expect(ok({ method: "DELETE", path: "/v1/work/w1", ifMatch: undefined })).toBe(false);
    expect(ok({ method: "DELETE", path: "/v1/work/w1" })).toBe(true);
    expect(ok({ method: "PATCH", ifMatch: undefined })).toBe(false);
    expect(ok({ method: "PUT", path: "/v1/work/w1/hold", ifMatch: undefined })).toBe(false);
    expect(ok({ method: "POST", path: "/v1/work" })).toBe(false);
  });

  it("orders by seq, then enqueue time, then id", () => {
    const a = { id: "a", seq: 2, enqueuedAt: "2026-12-01T09:00:00.000Z" };
    const b = { id: "b", seq: 1, enqueuedAt: "2026-12-01T11:00:00.000Z" };
    expect([a, b].sort(compareOutbox).map((x) => x.id)).toEqual(["b", "a"]);
    const c = { id: "c", seq: 1, enqueuedAt: "2026-12-01T10:00:00.000Z" };
    expect([b, c].sort(compareOutbox).map((x) => x.id)).toEqual(["c", "b"]);
    const d = { id: "d", seq: 1, enqueuedAt: "2026-12-01T10:00:00.000Z" };
    expect([d, c].sort(compareOutbox).map((x) => x.id)).toEqual(["c", "d"]);
  });
});

describe("conflict card", () => {
  const card = {
    kind: "conflict",
    outboxId: "ob-1",
    outboxType: "work",
    itemId: "w1",
    expectedRevision: 3,
    currentRevision: 5,
    queued: { method: "PATCH", path: "/v1/work/w1", body: { note: "mine" } },
    current: { id: "w1", title: "theirs" },
    machine: "m1",
    raisedAt: "2026-12-01T12:00:00.000Z",
    resolutions: ["reapply", "discard"],
  };
  it("carries both versions and offers no last-write-wins", () => {
    expect(ConflictCardSchema.safeParse(card).success).toBe(true);
    expect(ConflictCardSchema.safeParse({ ...card, resolutions: ["overwrite"] }).success).toBe(false);
    expect(ConflictCardSchema.safeParse({ ...card, currentRevision: 3 }).success).toBe(false);
    expect(ConflictCardSchema.safeParse({ ...card, outboxType: "activity" }).success).toBe(false);
    const { queued: _q, ...noQueued } = card;
    expect(ConflictCardSchema.safeParse(noQueued).success).toBe(false);
  });
});

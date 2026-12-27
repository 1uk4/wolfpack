import { describe, expect, it } from "vitest";
import {
  IdempotencyMismatchErrorSchema,
  IdempotencyRecordSchema,
  IdempotencySettingsSchema,
  classifyIdempotency,
  isIdempotencyExpired,
} from "./idempotency.js";

const hashA = `sha256:${"a".repeat(64)}`;
const hashB = `sha256:${"b".repeat(64)}`;
const record = { key: "k1", scope: "tok-1", bodyHash: hashA, answer: { status: 201, body: { id: "w1" } }, storedAt: "2026-12-01T00:00:00.000Z" };

describe("idempotency record", () => {
  it("parses a stored record and rejects a malformed body hash or extra field", () => {
    expect(IdempotencyRecordSchema.safeParse(record).success).toBe(true);
    expect(IdempotencyRecordSchema.safeParse({ ...record, bodyHash: "abc" }).success).toBe(false);
    expect(IdempotencyRecordSchema.safeParse({ ...record, extra: 1 }).success).toBe(false);
  });

  it("tells a replay from a mismatch from a new key", () => {
    expect(classifyIdempotency(undefined, hashA)).toBe("new");
    expect(classifyIdempotency(record, hashA)).toBe("replay");
    expect(classifyIdempotency(record, hashB)).toBe("mismatch");
  });

  it("keeps 7 days by default, takes the setting otherwise, and expires by the setting passed in", () => {
    expect(IdempotencySettingsSchema.parse({}).retentionDays).toBe(7);
    expect(IdempotencySettingsSchema.safeParse({ retentionDays: 0 }).success).toBe(false);
    const now = new Date("2026-12-08T00:00:01.000Z");
    expect(isIdempotencyExpired(record, now, 7)).toBe(true);
    expect(isIdempotencyExpired(record, now, 8)).toBe(false);
  });

  it("idempotency_mismatch is a 422 in the shared envelope", () => {
    const body = { error: { code: "idempotency_mismatch", message: "key reused with a different body", requestId: "r1" } };
    expect(IdempotencyMismatchErrorSchema.safeParse(body).success).toBe(true);
    expect(IdempotencyMismatchErrorSchema.safeParse({ error: { ...body.error, code: "conflict" } }).success).toBe(false);
  });
});

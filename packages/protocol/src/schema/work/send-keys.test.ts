import { describe, expect, it } from "vitest";
import { findV1Route } from "../../v1/routes.js";
import { CommandArgsSchemas, LinkCmdSchema } from "../cards/command.js";
import { CreateSendKeyBodySchema, CreatedSendKeySchema, SendBodySchema, SendKeySchema, SendResponseSchema, WolfSendResultSchema } from "./send-keys.js";

const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) => s.safeParse(v).success;
const record = { id: "sk-1", wolf: "alpha", label: "phone", createdAt: "2026-01-02T03:04:05Z", lastUsedAt: null, waiting: 0 };

describe("send keys", () => {
  it("takes a UUID or a date-time as the retry id and refuses other characters or lengths", () => {
    const id = (v: string) => ok(SendBodySchema, { id: v, text: "hi" });
    expect(["3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f", "2026-01-02T03:04:05.123+01:00", "a_b", "x".repeat(128)].map(id)).toEqual([true, true, true, true]);
    expect(["", "x".repeat(129), "a b", "a/b", "a\nb"].map(id)).toEqual([false, false, false, false, false]);
  });

  it("refuses blank or over-long text and unknown body fields, and keeps the text as sent", () => {
    expect(SendBodySchema.parse({ id: "1", text: "  hi\n" }).text).toBe("  hi\n");
    expect(ok(SendBodySchema, { id: "1", text: "x".repeat(32_000) })).toBe(true);
    for (const text of ["", " \n\t", "x".repeat(32_001)]) expect(ok(SendBodySchema, { id: "1", text })).toBe(false);
    expect(ok(SendBodySchema, { id: "1", text: "hi", wolf: "alpha" })).toBe(false);
  });

  it("answers a send with the two flags only", () => {
    expect(ok(SendResponseSchema, { accepted: false, waiting: true })).toBe(true);
    expect(ok(SendResponseSchema, { accepted: true, waiting: false, wolf: "alpha" })).toBe(false);
  });

  it("never carries the key or its hash in a listed record, and returns the key only on create", () => {
    expect(ok(SendKeySchema, record)).toBe(true);
    expect(ok(SendKeySchema, { ...record, key: "secret" })).toBe(false);
    expect(ok(SendKeySchema, { ...record, hash: "h" })).toBe(false);
    expect(ok(CreatedSendKeySchema, { ...record, key: "secret" })).toBe(true);
    expect(ok(CreatedSendKeySchema, record)).toBe(false);
    expect(ok(CreateSendKeyBodySchema, { wolf: "alpha", label: " " })).toBe(false);
  });

  it("sends wolf.send to the machine with its wolf, retry id and text, and takes one of four outcomes back", () => {
    const args = { wolf: "alpha", requestId: "r-1", text: "hi" };
    expect(ok(LinkCmdSchema, { t: "cmd", id: "c-1", kind: "wolf.send", args })).toBe(true);
    expect(ok(CommandArgsSchemas["wolf.send"], { ...args, thread: "x" })).toBe(false);
    for (const outcome of ["accepted", "unavailable", "refused", "unsupported"]) expect(ok(WolfSendResultSchema, { outcome })).toBe(true);
    expect(ok(WolfSendResultSchema, { outcome: "queued" })).toBe(false);
    const local = findV1Route("POST", "/v1/wolves/:name/send")!;
    expect(ok(local.body!, args)).toBe(true);
    expect(ok(local.response!, { outcome: "accepted" })).toBe(true);
  });

  it("marks only POST /v1/send as taking a send key, and does not exempt it from auth", () => {
    const send = findV1Route("POST", "/v1/send")!;
    expect([send.credential, send.authExempt]).toEqual(["send-key", false]);
  });
});

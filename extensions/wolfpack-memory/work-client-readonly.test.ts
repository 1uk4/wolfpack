/** (Tests: "create and note throw...", "a permission fault is its own typed error...") A hub that answers {code:"work_store_read_only"} reaches the model as plain words, from a write; reads are untouched. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkClient, WorkStorePermissionError, WorkStoreReadOnlyError } from "./work-client.js";

afterEach(() => vi.unstubAllGlobals());
const hub = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })));

describe("WorkClient on a read-only work store", () => {
  it("create and note throw a plain, typed read-only error (not a raw HTTP/EROFS message)", async () => {
    hub(503, { error: { code: "internal", message: "work store is read-only: this hub cannot write work items (nothing was changed)", details: { code: "work_store_read_only" } } });
    const c = new WorkClient("http://hub", "tok");
    const e = await c.create({ kind: "task", domain: "personal", title: "t", assignee: "my-host-2" } as never).catch((x) => x);
    expect(e).toBeInstanceOf(WorkStoreReadOnlyError);
    expect(e.message).toMatch(/work store is read-only on this host/);
    expect(e.message).toMatch(/Do not retry/);
    expect(e.message).not.toMatch(/EROFS|HTTP 5/);
    await expect(c.note("work-personal-abcd123", "x")).rejects.toBeInstanceOf(WorkStoreReadOnlyError);
  });
  it("a permission fault is its own typed error and never says writes are turned off", async () => {
    hub(500, { error: { code: "internal", message: "work store write was refused with a permission error", details: { code: "work_store_permission_denied" } } });
    const e = await new WorkClient("http://hub", "tok").create({ kind: "task", domain: "personal", title: "t", assignee: "my-host-2" } as never).catch((x) => x);
    expect(e).toBeInstanceOf(WorkStorePermissionError);
    expect(e.message).toMatch(/permission fault/);
    expect(e.message).toMatch(/owner to check/);
    expect(e.message).not.toMatch(/turned off|read-only/);
  });
  it("a not_assignee refusal reaches the model as plain words with the hub's reason", async () => {
    hub(403, { error: { code: "forbidden", message: "assigned to ranger; only ranger or the owner can change it", details: { code: "not_assignee" } } });
    const e = await new WorkClient("http://hub", "tok").retitle("work-personal-abcd123", "x").catch((x) => x);
    expect(e.message).toMatch(/you are not the assignee/);
    expect(e.message).toMatch(/Do not retry/);
    expect(e.message).toMatch(/only ranger or the owner can change it/);
  });
  it("other errors keep their message", async () => {
    hub(404, { error: { code: "not_found", message: "Work item not found: x" } });
    await expect(new WorkClient("http://hub", "tok").get("work-personal-abcd123")).rejects.toThrow("Work item not found: x");
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetWorkRead, shareWorkReads } from "@wolfpack/memory";
import { WorkClient } from "./work-client.js";

const ID = "work-personal-abcd123";
const item = (title: string) => ({ id: ID, kind: "task", domain: "personal", title, stage: "build" });
let dir: string | undefined;
afterEach(() => {
  vi.useRealTimers();
  forgetWorkRead(ID);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const read = () => shareWorkReads(() => new WorkClient("http://hub", "tok").getShared(ID));

describe("the shared read of one item", () => {
  it("answers a hub timeout from the local work copy, without asking again", async () => {
    dir = mkdtempSync(join(tmpdir(), "work-shared-"));
    mkdirSync(join(dir, "items"));
    writeFileSync(join(dir, "items", `${ID}.json`), JSON.stringify({ id: ID, etag: "e1", item: item("From the copy"), body: "" }));
    writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 1, syncedAt: Date.now(), items: { [ID]: "e1" } }));
    vi.stubEnv("WORKERD_WORK_COPY_DIR", dir);
    let gets = 0;
    vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
      gets++;
      return new Promise((_, fail) => init.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const answer = read();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toMatchObject({ title: "From the copy" });
    expect(gets).toBe(1);
  });

  it.each([401, 500])("asks again as a plain read does after HTTP %i", async (status) => {
    const replies = [
      new Response(JSON.stringify({ error: { code: "x", message: "no", requestId: "r" } }), { status }),
      new Response(JSON.stringify({ item: item("Asked again") })),
    ];
    vi.stubGlobal("fetch", () => Promise.resolve(replies.shift()));
    expect(await read()).toMatchObject({ title: "Asked again" });
  });
});

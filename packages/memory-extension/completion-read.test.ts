import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFocusStore, fetchWorkItem, forgetWorkRead, shareWorkReads } from "@wolfpack/memory";
import createTasksExtension, { forgetCompletions, readBoundTask } from "./unified-tasks.js";
import { readFocusOfConversation } from "./conversation-binding.js";

const ID = "work-wolfpack-once001";
const elsewhere = AsyncLocalStorage.snapshot();
const HUB = { endpoint: "http://127.0.0.1:1", token: "t" };
let den: string;
let gets: number;
let stage: string;
let silent: boolean;
let gone: boolean;

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "one-read-"));
  gets = 0;
  stage = "build";
  silent = false;
  gone = false;
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  vi.stubEnv("WORK_ENDPOINT", HUB.endpoint);
  vi.stubEnv("WORK_TOKEN", HUB.token);
  vi.stubGlobal("fetch", (_url: unknown, init: RequestInit = {}) => {
    gets++;
    if (silent) return new Promise((_, fail) => init.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
    if (gone) return Promise.resolve(new Response(JSON.stringify({ error: { code: "not_found", message: "no", requestId: "r" } }), { status: 404 }));
    const item = { id: ID, kind: "task", domain: "wolfpack", title: "Demo", stage, partOf: null };
    return Promise.resolve(new Response(JSON.stringify({ item, body: "" })));
  });
  createTasksExtension({}, { wolfDen: den, wolfName: "howler", domains: ["wolfpack"], wolfConfig: {} });
  for (const cid of [1, 2]) createFocusStore(den).setForConversation(cid, { itemId: ID, workspace: "wolfpack", since: "2026-10-27T00:00:00Z" });
});
afterEach(() => {
  vi.useRealTimers();
  forgetWorkRead(ID);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});

const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
const check = (conversationId = 1) => readBoundTask({ wolfDen: den, conversationId });

describe("the bound item's completion check", () => {
  it("shares its hub read with the message's later readers", async () => {
    await shareWorkReads(async () => {
      await check();
      expect(await fetchWorkItem(ID, HUB)).toMatchObject({ kind: "ok" });
    });
    expect(gets).toBe(1);
  });

  it.each([
    ["unbinds on an item shipped", () => (stage = "shipped"), null],
    ["stays bound on an item deleted", () => (gone = true), ID],
  ])("%s on the hub between two messages", async (_name, change, bound) => {
    const message = () => shareWorkReads(() => check());
    expect((await message())?.taskId).toBe(ID);
    const later = Date.now() + 11_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    change();
    expect((await message())?.taskId ?? null).toBe(bound);
    expect(gets).toBe(2);
  });

  it("unbinds both of two threads sending at once", async () => {
    stage = "shipped";
    expect(await Promise.all([1, 2].map((cid) => shareWorkReads(() => check(cid))))).toEqual([null, null]);
    expect([readFocusOfConversation(den, 1), readFocusOfConversation(den, 2)]).toEqual([null, null]);
  });

  it("does not ask a silent hub again for the same message", async () => {
    silent = true;
    fakeClock();
    await shareWorkReads(async () => {
      const first = check();
      await vi.waitFor(() => expect(gets).toBe(1));
      await vi.advanceTimersByTimeAsync(2000);
      const second = check();
      await vi.advanceTimersByTimeAsync(2000);
      await Promise.all([first, second]);
      await check();
      await fetchWorkItem(ID, HUB);
    });
    expect(gets).toBe(1);
  });

  it("unbinds from the local work copy when the message's read of the item had timed out", async () => {
    const copy = join(den, "copy");
    mkdirSync(join(copy, "items"), { recursive: true });
    const item = { id: ID, kind: "task", domain: "wolfpack", title: "Demo", stage: "shipped" };
    writeFileSync(join(copy, "items", `${ID}.json`), JSON.stringify({ id: ID, etag: "e1", item, body: "" }));
    writeFileSync(join(copy, "index.json"), JSON.stringify({ version: 1, syncedAt: Date.now(), items: { [ID]: "e1" } }));
    vi.stubEnv("WORKERD_WORK_COPY_DIR", copy);
    silent = true;
    fakeClock();
    await shareWorkReads(async () => {
      const section = fetchWorkItem(ID, HUB);
      await vi.advanceTimersByTimeAsync(3000);
      await section;
      await check();
    });
    await vi.waitFor(() => expect(readFocusOfConversation(den, 1)).toBeNull());
    expect(gets).toBe(1);
  });

  it("stays bound on an item another thread reopened after this message read it", async () => {
    stage = "shipped";
    await shareWorkReads(async () => {
      await fetchWorkItem(ID, HUB);
      stage = "build";
      elsewhere(() => forgetCompletions(den, [ID]));
      expect((await check())?.taskId).toBe(ID);
    });
  });
});

/** Seam: the loop writes (saveLoopWrites, createLoopItem) against a stand-in for the Work API (the system boundary). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBrowserClient } from "@wolfpack/client/browser";
import type { Api } from "../../shared/sdk";
import { createLoopItem, draftLoop, ensureLoopsInitiative, isThreadRemoved, runLoopNow, saveLoopWrites, setLoopEnabled } from "./service.ts";

type Call = { op: string; body?: unknown; ifMatch?: string };
function fakeApi(
  item: Record<string, unknown> = {},
  existing: { id: string; domain: string; kind: string; title: string }[] = [],
  body?: string,
): { api: Api; calls: Call[] } {
  const calls: Call[] = [];
  let etag = 0;
  const work = {
    get: async () => ({ item, body, etag: `e${++etag}` }),
    update: async (a: { body: unknown }, o?: { ifMatch?: string }) => {
      calls.push({ op: "update", body: a.body, ...(o?.ifMatch ? { ifMatch: o.ifMatch } : {}) });
      return { item };
    },
    list: async () => ({ items: existing, next: null }),
    create: async (a: { body: unknown }) => {
      calls.push({ op: "create", body: a.body });
      return { item: { id: `work-new${calls.length}` } };
    },
  };
  return { api: { work } as unknown as Api, calls };
}
const write = { loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", model: null }, durationMinutes: 20 } as const;

describe("loop writes", () => {
  it("writes Prompt, cap, then the loop block, one field each with a fresh etag, keeping enabled and lastRun", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "x", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } });
    await saveLoopWrites(api, { id: "work-a", write, prompt: "New prompt" });
    assert.deepEqual(calls, [
      { op: "update", body: { section: { name: "Prompt", text: "New prompt" } }, ifMatch: "e1" },
      { op: "update", body: { schedule: { minutes: 20 } }, ifMatch: "e2" },
      { op: "update", body: { loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } }, ifMatch: "e3" },
    ]);
  });

  it("sends only the parts that changed", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "x", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null } });
    await saveLoopWrites(api, { id: "work-a", write, prompt: "same", prev: { write: { ...write, durationMinutes: 15 }, prompt: "same" } });
    assert.deepEqual(
      calls.map((c) => Object.keys(c.body as object)),
      [["schedule"]],
    );
  });

  const newLoop = { title: "Digest", domain: "personal", wolf: "atlas", prompt: "P", settings: { ...write.loop, durationMinutes: 20 }, parent: "work-init" };
  const loopItem = { loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } };

  it("creates a new loop paused under the given Loops initiative, then enables it last", async () => {
    const { api, calls } = fakeApi(loopItem);
    const r = await createLoopItem(api, newLoop);
    assert.deepEqual(r, { id: "work-new1" });
    const created = calls[0]!.body as { partOf: string; kind: string; loop: { enabled: boolean } };
    assert.deepEqual([calls[0]!.op, created.kind, created.partOf, created.loop.enabled], ["create", "task", "work-init", false]);
    assert.deepEqual(
      calls.slice(1).map((c) => Object.keys(c.body as object)),
      [["section"], ["schedule"], ["loop"]],
    );
    assert.equal((calls[3]!.body as { loop: { enabled: boolean } }).loop.enabled, true);
  });

  for (const failing of ["prompt", "cap", "enable"] as const) {
    it(`a failed ${failing} step returns the created id, and resuming never creates again`, async () => {
      const { api, calls } = fakeApi(loopItem);
      const upd = api.work.update.bind(api.work);
      const key = { prompt: "section", cap: "schedule", enable: "loop" }[failing];
      let fail = true;
      (api.work as { update: unknown }).update = (async (a: { body: object }, o: unknown) => {
        if (fail && key in a.body) throw new Error("hub said no");
        return upd(a as never, o as never);
      }) as typeof upd;
      const first = await createLoopItem(api, newLoop);
      assert.deepEqual(first, { id: "work-new1", failed: { step: failing, message: "hub said no" } });
      fail = false;
      const done = await createLoopItem(api, { ...newLoop, resume: { id: first.id, from: failing } });
      assert.deepEqual(done, { id: "work-new1" });
      assert.equal(calls.filter((c) => c.op === "create").length, 1);
    });
  }

  it("finds the oldest Loops initiative of its own domain, and makes one when only another domain has it", async () => {
    const { api, calls } = fakeApi({}, [
      { id: "work-b", domain: "personal", kind: "initiative", title: "Loops", created: "2026-12-02" } as never,
      { id: "work-a", domain: "personal", kind: "initiative", title: "Loops", created: "2026-12-01" } as never,
    ]);
    // another domain's "Loops" initiative must not count
    const none = fakeApi({}, [{ id: "work-other", domain: "other", kind: "initiative", title: "Loops" }]);
    assert.equal(await ensureLoopsInitiative(none.api, "personal", "atlas"), "work-new1");
    assert.deepEqual(none.calls[0]!.body, { kind: "initiative", domain: "personal", title: "Loops", assignee: "atlas", standing: true });
    assert.equal(await ensureLoopsInitiative(api, "personal", "atlas"), "work-a");
    assert.equal(calls.length, 0);
  });

  it("a second precondition failure says someone else changed the loop", async () => {
    const { api } = fakeApi({ loop: { enabled: true, lastRun: null } });
    (api.work as { update: unknown }).update = (async () => {
      throw Object.assign(new Error("etag"), { code: "precondition_failed" });
    }) as never;
    await assert.rejects(saveLoopWrites(api, { id: "work-a", write, prompt: "x" }), /Someone else changed this loop; reload and try again/);
  });

  it("names the failed step and refuses to guess enabled for a non-loop", async () => {
    const { api } = fakeApi({});
    await assert.rejects(saveLoopWrites(api, { id: "work-a", write }), /Saving the loop settings failed: This item is not a loop yet/);
  });

  it("making a loop never overwrites a different prompt added meanwhile, and carries on when it is the same text", async () => {
    const body = "# T\n\n## Prompt\n\nTheirs.\n";
    const taken = fakeApi({}, [], body);
    await assert.rejects(saveLoopWrites(taken.api, { id: "work-a", write, prompt: "Mine.", enabled: true }), /^Error: Someone else added a prompt/);
    assert.deepEqual(taken.calls, []);
    const same = fakeApi({}, [], body);
    await saveLoopWrites(same.api, { id: "work-a", write, prompt: "Theirs.\n", enabled: true });
    assert.deepEqual(
      same.calls.map((c) => Object.keys(c.body as object)),
      [["schedule"], ["loop"]],
    );
  });

  it("writes no prompt into an item whose text has an unclosed code block", async () => {
    const { api, calls } = fakeApi({}, [], "# T\n\n```\nhalf a block\n");
    await assert.rejects(saveLoopWrites(api, { id: "work-a", write, prompt: "Mine.", enabled: true }), /open ``` block/);
    assert.deepEqual(calls, []);
  });

  it("finds the domain's Loops initiative on page 2 through the real client, sending workspace like the hub requires", async () => {
    const listCalls: URL[] = [];
    const row = (id: string, domain: string, title: string) => ({
      id,
      domain,
      kind: "initiative",
      title,
      stage: "active",
      dependsOn: [],
      created: "2026-01-01",
    });
    const all = [row("work-demo-1", "demo", "Other"), row("work-other-1", "other", "Loops"), row("work-demo-2", "demo", "Loops")];
    const known = new Set(["domain", "workspace", "ids", "stage", "assignee", "partOf", "kind", "area", "fields", "archived", "graduated", "limit", "cursor"]);
    const bad = (message: string) => Response.json({ error: { code: "invalid_request", message } }, { status: 400 });
    const fetchStub: typeof fetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://hub");
      if (url.pathname !== "/v1/work") return Response.json({ error: { code: "not_found", message: url.pathname } }, { status: 404 });
      listCalls.push(url);
      const q = url.searchParams;
      // The hub's rules (hubListWork): known params only, a domain-shaped name, and a domain, ids or partOf.
      for (const k of q.keys()) if (!known.has(k)) return bad(`unknown filter ${k}`);
      const domain = q.get("domain") ?? q.get("workspace");
      if (!domain && !q.get("ids") && !q.get("partOf")) return bad("domain is required");
      if (domain && !/^[a-z0-9][a-z0-9-]*$/.test(domain)) return bad("domain must be lower-case letters, digits and hyphens");
      const mine = all.filter((i) => i.domain === domain);
      const cursor = q.get("cursor");
      const rest = cursor ? mine.filter((i) => i.id > cursor) : mine;
      const page = rest.slice(0, 1); // one row per page, whatever the limit
      return Response.json({ items: page, next: rest.length > 1 ? page[0]!.id : null });
    };
    const api = createBrowserClient({ fetch: fetchStub, baseUrl: "http://hub" } as never).api;
    assert.equal(await ensureLoopsInitiative(api, "demo", "wolf-a"), "work-demo-2");
    assert.ok(listCalls.length >= 2, "two pages were read");
    assert.deepEqual(
      listCalls.map((u) => u.searchParams.get("workspace")),
      listCalls.map(() => "demo"),
    );
  });
});

describe("a loop's model pick", () => {
  const pick = { provider: "acme", id: "large-1" };
  const stored = { loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null, model: pick } };
  const withModel = (model: typeof pick | null) => ({ ...write, loop: { ...write.loop, model } });
  const loopOf = (c: Call | undefined) => (c!.body as { loop: Record<string, unknown> }).loop;

  it("is written when set or cleared (null), and left out when unchanged", async () => {
    const save = async (from: typeof pick | null, to: typeof pick | null, repeat: string = write.loop.repeat) => {
      const { api, calls } = fakeApi(stored);
      const next = withModel(to);
      await saveLoopWrites(api, { id: "work-a", write: { ...next, loop: { ...next.loop, repeat } }, prev: { write: withModel(from) } });
      return calls;
    };
    assert.deepEqual(loopOf((await save(null, pick))[0]).model, pick);
    assert.equal(loopOf((await save(pick, null))[0]).model, null);
    assert.equal("model" in loopOf((await save(pick, pick, "0 9 * * *"))[0]), false);
    assert.deepEqual(await save(pick, { ...pick }), []);
  });

  it("survives pause and resume: the toggle leaves it out of the write", async () => {
    for (const enabled of [false, true]) {
      const { api, calls } = fakeApi(stored);
      await setLoopEnabled(api, "work-a", enabled);
      assert.equal("model" in loopOf(calls[0]), false);
    }
  });

  it("is in the created loop, and resuming a failed create does not overwrite it", async () => {
    const { api, calls } = fakeApi(stored);
    const n = {
      title: "Digest",
      domain: "personal",
      wolf: "atlas",
      prompt: "P",
      settings: { ...write.loop, durationMinutes: 20, model: pick },
      parent: "work-init",
    };
    await createLoopItem(api, n);
    assert.deepEqual(loopOf(calls[0]).model, pick);
    calls.length = 0;
    await createLoopItem(api, { ...n, resume: { id: "work-new1", from: "enable" } });
    assert.deepEqual(
      calls.map((c) => "model" in loopOf(c)),
      [false],
    );
  });
});

describe("loop engine routes", () => {
  it("run now reports an already running loop instead of throwing on 409", async () => {
    const api = {
      work: {
        postLoopRunNow: async () => {
          throw Object.assign(new Error("busy"), { status: 409 });
        },
      },
    } as unknown as Api;
    assert.deepEqual(await runLoopNow(api, "work-a"), { alreadyRunning: true });
  });

  it("run now returns started on success and rethrows other errors", async () => {
    const ok = { work: { postLoopRunNow: async () => ({ runId: "r1" }) } } as unknown as Api;
    assert.deepEqual(await runLoopNow(ok, "work-a"), { alreadyRunning: false });
    const bad = {
      work: {
        postLoopRunNow: async () => {
          throw Object.assign(new Error("no"), { status: 403 });
        },
      },
    } as unknown as Api;
    await assert.rejects(runLoopNow(bad, "work-a"), /no/);
  });

  it("draft posts the description and maps the flat answer to wizard settings", async () => {
    let sent: unknown;
    const api = {
      work: {
        postLoopDraft: async (a: { body: unknown }) => {
          sent = a.body;
          return { title: "Digest", prompt: "P", repeat: "0 8 * * *", whenBusy: "parallel", ifOffline: "retry", durationMinutes: 20, dropAfterMinutes: 45 };
        },
      },
    } as unknown as Api;
    const d = await draftLoop(api, { domain: "personal", wolf: "atlas", description: "digest" });
    assert.deepEqual(sent, { domain: "personal", wolf: "atlas", description: "digest" });
    assert.deepEqual(d, {
      title: "Digest",
      prompt: "P",
      settings: { repeat: "0 8 * * *", whenBusy: "parallel", ifOffline: "retry", durationMinutes: 20, dropAfterMinutes: 45 },
    });
  });

  it("a 404 on the run's thread means it was removed; other failures do not", async () => {
    const gone = {
      threads: {
        get: async () => {
          throw Object.assign(new Error("x"), { status: 404 });
        },
      },
    } as unknown as Api;
    const down = {
      threads: {
        get: async () => {
          throw Object.assign(new Error("x"), { status: 500 });
        },
      },
    } as unknown as Api;
    const here = { threads: { get: async () => ({}) } } as unknown as Api;
    assert.deepEqual([await isThreadRemoved(gone, "a/t"), await isThreadRemoved(down, "a/t"), await isThreadRemoved(here, "a/t")], [true, false, false]);
  });
});

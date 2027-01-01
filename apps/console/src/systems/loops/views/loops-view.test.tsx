import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { LoopsView } = await import("./loops-view.tsx");
const { LoopPanel } = await import("./loop-panel.tsx");
const { useLoops } = await import("../hooks.ts");

afterEach(unmountView);

describe("Loops page list states", () => {
  it("shows No loops yet and no error when the hub has no loops", async () => {
    const api = { work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    assert.match(text(m.host), /No loops yet/);
    assert.doesNotMatch(text(m.host), /Could not load loops/);
  });

  it("shows Could not load loops with Retry when the hub refuses the list", async () => {
    const api = { work: { listLoops: async () => Promise.reject(Object.assign(new Error("boom"), { status: 500 })) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    assert.match(text(m.host), /Could not load loops/);
    assert.match(text(m.host), /Retry/);
  });
});

const loop = (id: string, title: string) => ({
  id,
  title,
  domain: "wolfpack",
  assignee: "alpha",
  durationMinutes: 10,
  loop: { repeat: "0 8 * * 1-5", whenBusy: "wait", ifOffline: "skip", enabled: true },
  runs7d: { ok: 0, failed: 0, skipped: 0 },
});

describe("Loops empty state", () => {
  it("explains loops and offers one primary New loop that opens the wizard, without Now or Today", async () => {
    const api = { work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    const t = text(m.host);
    assert.match(t, /No loops yet/);
    assert.match(t, /A loop is a job a wolf runs on a schedule/);
    assert.doesNotMatch(t, /Example:/);
    assert.doesNotMatch(t, /Nothing running/);
    assert.doesNotMatch(t, /Today/);
    const btns = [...m.host.querySelectorAll("button")].filter((b) => /New loop/.test(b.textContent ?? ""));
    assert.equal(btns.length, 1);
    await act(async () => {
      btns[0]!.click();
      await tick(15);
    });
    assert.ok(document.body.querySelector("select"));
  });

  it("shows exactly one disabled New loop when there are no loops and writes are off", async () => {
    const api = { work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await act(async () => {
      m.connection.report("fail");
      await tick();
    });
    const btns = [...m.host.querySelectorAll("button")].filter((b) => /New loop/.test(b.textContent ?? ""));
    assert.equal(btns.length, 1);
    assert.equal(btns[0]!.disabled, true);
    assert.match(text(m.host), /unavailable while the hub is offline/);
  });

  it("says No loops match when the filters hide every loop and Clear filters brings the rows back", async () => {
    const api = {
      work: {
        listLoops: async () => ({ timezone: "UTC", items: [{ ...loop("a", "Review sweep"), loop: { ...loop("a", "").loop, enabled: false } }], next: null }),
      },
    };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    await act(async () => {
      m.host.querySelector<HTMLElement>("#loops-enabled-only")!.click();
      await tick();
    });
    assert.match(text(m.host), /No loops match/);
    assert.doesNotMatch(text(m.host), /No loops yet/);
    const clear = [...m.host.querySelectorAll("button")].find((b) => /Clear filters/.test(b.textContent ?? ""));
    await act(async () => {
      clear!.click();
      await tick();
    });
    assert.match(text(m.host), /Review sweep/);
  });
});

describe("New loop wizard domains", () => {
  it("lists the owner's workspaces in Domain and the wolves in Wolf on a pack with no loops", async () => {
    const api = {
      work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) },
      workspaces: { list: async () => ({ items: [{ id: "wolfpack" }, { id: "personal" }], next: null }) },
      wolves: {
        list: async () => ({
          items: [
            { name: "alpha", status: "active" },
            { name: "beta", status: "active" },
          ],
        }),
      },
    };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    const btn = [...m.host.querySelectorAll("button")].find((b) => /New loop/.test(b.textContent ?? ""));
    await act(async () => {
      btn!.click();
      await tick(15);
    });
    const [domain, wolf] = [...document.body.querySelectorAll("select")];
    const opts = (s: Element | undefined) => [...(s?.querySelectorAll("option") ?? [])].map((o) => o.textContent);
    assert.deepEqual(opts(domain), ["Pick a domain", "personal", "wolfpack"]);
    assert.deepEqual(opts(wolf), ["Pick a wolf", "alpha", "beta"]);
  });

  it("shows a workspace added after the first load once the workspaces cache is invalidated", async () => {
    let items = [{ id: "wolfpack" }];
    const api = {
      work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) },
      workspaces: { list: async () => ({ items, next: null }) },
      wolves: { list: async () => ({ items: [] }) },
    };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    const btn = [...m.host.querySelectorAll("button")].find((b) => /New loop/.test(b.textContent ?? ""));
    await act(async () => {
      btn!.click();
      await tick(15);
    });
    const opts = () => [...(document.body.querySelector("select")?.querySelectorAll("option") ?? [])].map((o) => o.textContent);
    assert.deepEqual(opts(), ["Pick a domain", "wolfpack"]);
    items = [{ id: "wolfpack" }, { id: "personal" }];
    await act(async () => {
      await m.queryClient.invalidateQueries({ queryKey: ["pack", "workspaces"] });
      await tick(15);
    });
    assert.deepEqual(opts(), ["Pick a domain", "personal", "wolfpack"]);
  });
});

describe("Loop editor after a failed save", () => {
  it("does not write an untouched prompt over a newer one on the retry", async () => {
    let prompt = "Old.";
    let fail = true;
    const writes: string[] = [];
    const api = {
      work: {
        listLoops: async () => ({ timezone: "UTC", items: [{ ...loop("a", "Sweep"), prompt, capMinutes: 10 }], next: null }),
        listLoopRuns: async () => ({ items: [] }),
        get: async () => ({ item: { loop: loop("a", "").loop }, etag: "e", body: `## Prompt\n\n${prompt}\n` }),
        update: async (a: { body: object }) => {
          if (fail) throw new Error("hub said no");
          writes.push(...Object.keys(a.body));
          return {};
        },
      },
    };
    function Panel() {
      const item = useLoops().data?.items[0];
      return item ? <LoopPanel loop={item} tz="UTC" onClose={() => {}} onToggle={() => {}} /> : null;
    }
    const m = await mountView(<Panel />, { hash: "#/loops", api });
    const click = (name: RegExp) =>
      act(async () => {
        button(m.host, name)!.click();
        await tick();
      });
    const submit = () =>
      act(async () => {
        m.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        await tick();
      });
    await click(/^Edit$/);
    await click(/^Retry$/);
    prompt = "Newer.";
    await submit();
    assert.match(text(m.host), /Saving the loop settings failed: hub said no/);
    fail = false;
    await submit();
    assert.deepEqual(writes, ["loop"]);
  });
});

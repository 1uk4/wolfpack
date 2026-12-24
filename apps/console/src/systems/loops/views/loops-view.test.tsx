import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { LoopsView } = await import("./loops-view.tsx");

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

describe("New loop wizard domains", () => {
  it("lists the owner's workspaces in Domain and the wolves in Wolf on a pack with no loops", async () => {
    const api = {
      work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) },
      workspaces: { list: async () => ({ items: [{ id: "wolfpack" }, { id: "personal" }], next: null }) },
      wolves: { list: async () => ({ items: [{ name: "1uk4", status: "active" }, { name: "hal", status: "active" }] }) },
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
    assert.deepEqual(opts(wolf), ["Pick a wolf", "1uk4", "hal"]);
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

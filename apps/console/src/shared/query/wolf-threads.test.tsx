import { mountView, tick, unmountView, fakeHub } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { useWolfThreads } = await import("./frame-hooks.ts");

afterEach(unmountView);

const t = (id: string, status: string) => ({ id, wolf: "alpha", status });

function List({ wolf }: { wolf?: string }) {
  const { data } = useWolfThreads(wolf);
  return <span data-wolf={wolf ?? "all"}>{data ? data.map((x) => `${x.id}:${x.status}`).join(",") : "loading"}</span>;
}

describe("per-wolf thread lists", () => {
  it("follows pages, passes the wolf, keeps status, and refreshes on a thread event", async () => {
    const queries: unknown[] = [];
    let busy = "busy";
    const api = {
      threads: {
        list: async (a?: { query?: { wolf?: string; cursor?: string } }) => {
          queries.push(a?.query ?? null);
          return a?.query?.cursor ? { items: [t("t2", "idle")], next: null } : { items: [t("t1", busy)], next: "c1" };
        },
      },
    };
    const hub = fakeHub();
    const m = await mountView(
      <>
        <List wolf="alpha" />
        <List />
      </>,
      { hash: "#/", api, hub },
    );
    const txt = (k: string) => m.host.querySelector(`[data-wolf="${k}"]`)?.textContent;
    assert.equal(txt("alpha"), "t1:busy,t2:idle");
    assert.equal(txt("all"), "t1:busy,t2:idle");
    assert.ok(queries.some((q) => (q as { wolf?: string } | null)?.wolf === "alpha"));
    assert.ok(queries.some((q) => !(q as { wolf?: string } | null)?.wolf));
    busy = "idle";
    await act(async () => {
      hub.emit("thread.events", "thread-updated");
      await tick();
    });
    assert.equal(txt("alpha"), "t1:idle,t2:idle");
  });
});

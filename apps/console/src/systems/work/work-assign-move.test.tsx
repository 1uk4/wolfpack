import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { useAssignWork, useMoveWork, useWorkItem } = await import("./hooks.ts");

afterEach(unmountView);

type Out = { ok: boolean; etag?: string; reassigned?: unknown; code?: string };
let out: Out | null = null;

function Rows({ id, watch }: { id: string; watch: boolean }) {
  const assign = useAssignWork();
  const move = useMoveWork();
  const cached = useWorkItem(watch ? id : null);
  void cached;
  const show = (r: Awaited<ReturnType<typeof assign.run>>) => {
    out = r.ok ? { ok: true, etag: r.data.etag, reassigned: r.data.reassigned } : { ok: false, code: r.error.code };
  };
  return (
    <>
      <button onClick={() => void assign.run({ id, wolf: "alpha" }).then(show)}>assign</button>
      <button onClick={() => void move.run({ id, to: null }).then(show)}>move</button>
    </>
  );
}

function fake(opts: { staleFirst?: boolean } = {}) {
  const calls: string[] = [];
  let etag = "1.1";
  let stale = opts.staleFirst ?? false;
  const api = {
    work: {
      get: async () => {
        calls.push("get");
        return { item: { id: "work-a-One0001", title: "T", kind: "task", stage: "plan", domain: "a", dependsOn: [] }, body: "", etag };
      },
      getRecord: async () => {
        throw Object.assign(new Error("none"), { code: "not_found" });
      },
      list: async () => ({ items: [], next: null }),
      update: async (a: { body: unknown }, o: { ifMatch: string }) => {
        calls.push(`patch ${JSON.stringify(a.body)} if-match ${o.ifMatch}`);
        if (stale) {
          stale = false;
          etag = "1.2";
          throw new V1ClientError("precondition_failed", "moved", undefined, undefined, 412);
        }
        return {
          item: { id: "work-a-One0001", title: "T", kind: "task", stage: "plan", domain: "a" },
          etag: "1.3",
          reassigned: [{ id: "work-a-One0001", from: null, to: "alpha" }],
        };
      },
    },
  };
  return { api, calls };
}
const click = async (m: Awaited<ReturnType<typeof mountView>>, label: string) => {
  const b = [...m.host.querySelectorAll("button")].find((x) => x.textContent === label)!;
  await act(async () => {
    b.click();
    await tick();
  });
};

describe("assign and move from the Work list", () => {
  it("assign fetches the etag when the item is not cached, then patches with If-Match and returns etag and reassigned", async () => {
    const { api, calls } = fake();
    const m = await mountView(<Rows id="work-a-One0001" watch={false} />, { hash: "#/", api });
    await click(m, "assign");
    assert.deepEqual(calls, ["get", 'patch {"assignee":"alpha"} if-match 1.1']);
    assert.deepEqual(out, { ok: true, etag: "1.3", reassigned: [{ id: "work-a-One0001", from: null, to: "alpha" }] });
  });

  it("move uses the cached item's etag without a second GET, and sends moveTo null for top level", async () => {
    const { api, calls } = fake();
    const m = await mountView(<Rows id="work-a-One0001" watch />, { hash: "#/", api });
    calls.length = 0;
    await click(m, "move");
    assert.equal(calls[0], 'patch {"moveTo":null} if-match 1.1');
  });

  it("a stale etag is refetched and the patch retried once", async () => {
    const { api, calls } = fake({ staleFirst: true });
    const m = await mountView(<Rows id="work-a-One0001" watch={false} />, { hash: "#/", api });
    await click(m, "assign");
    assert.deepEqual(calls, ["get", 'patch {"assignee":"alpha"} if-match 1.1', "get", 'patch {"assignee":"alpha"} if-match 1.2']);
    assert.equal(out?.ok, true);
  });
});

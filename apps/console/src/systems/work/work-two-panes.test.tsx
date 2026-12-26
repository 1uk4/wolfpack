import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { useWorkItem } = await import("./hooks.ts");

afterEach(unmountView);

/** One pane: a Work item hook for one id, rendered as its title (or the error). */
function Pane({ id }: { id: string }) {
  const { data, error, refresh } = useWorkItem(id);
  return (
    <section data-pane={id}>
      <span>{data ? data.item.title : error ? `error ${error.code}` : "loading"}</span>
      <button onClick={() => void refresh()}>refresh {id}</button>
    </section>
  );
}

describe("Work hooks in two panes", () => {
  it("two items mounted side by side in one client load, refresh and fail independently", async () => {
    const gets: string[] = [];
    const api = {
      work: {
        get: async (a: { path: { id: string } }) => {
          gets.push(a.path.id);
          if (a.path.id === "work-alpha-Bad0001") throw new V1ClientError("not_found", "gone", undefined, undefined, 404);
          return { item: { id: a.path.id, title: `Title of ${a.path.id}`, kind: "task", stage: "plan", domain: "alpha", dependsOn: [] }, body: "", etag: "1" };
        },
        getRecord: async () => {
          throw Object.assign(new Error("none"), { code: "not_found" });
        },
        list: async () => ({ items: [], next: null }),
      },
    };
    const m = await mountView(
      <>
        <Pane id="work-alpha-One0001" />
        <Pane id="work-alpha-Two0001" />
        <Pane id="work-alpha-Bad0001" />
      </>,
      { hash: "#/", api },
    );
    const pane = (id: string) => m.host.querySelector(`[data-pane="${id}"] span`)?.textContent;
    assert.equal(pane("work-alpha-One0001"), "Title of work-alpha-One0001");
    assert.equal(pane("work-alpha-Two0001"), "Title of work-alpha-Two0001");
    assert.equal(pane("work-alpha-Bad0001"), "error not_found");
    gets.length = 0;
    const refreshOne = [...m.host.querySelectorAll("button")].find((b) => b.textContent === "refresh work-alpha-One0001")!;
    await act(async () => {
      refreshOne.click();
      await tick();
    });
    assert.deepEqual(gets, ["work-alpha-One0001"]);
  });
});

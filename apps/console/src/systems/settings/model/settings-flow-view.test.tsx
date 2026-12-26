import { act, useState } from "react";
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { CORE_SYSTEM_MAPS } from "@wolfpack/protocol";
const { layoutMap } = await import("./flow-layout.ts");

const { Flow } = await import("../views/how-it-works.tsx");
afterEach(unmountView);

let pick: (i: number) => void = () => {};
function Switch() {
  const [i, set] = useState(0);
  pick = set;
  return <Flow map={CORE_SYSTEM_MAPS[i]!} ids={null} onOpen={() => {}} />;
}

it("draws every core map, switching from a bigger map to a smaller one, without throwing", async () => {
  const { host } = await mountView(<Switch />, { hash: "#/settings?page=how", api: {} });
  for (let i = 0; i < CORE_SYSTEM_MAPS.length; i++) {
    if (CORE_SYSTEM_MAPS[i]!.layout === "stack") continue;
    await act(async () => {
      pick(i);
    });
    for (
      let k = 0;
      k < 100 && host.querySelectorAll("path[marker-end]").length !== (await layoutMap(CORE_SYSTEM_MAPS[i]!)).edges.filter((e) => !e.back).length;
      k++
    )
      await act(async () => {
        await tick(30, { settle: false });
      });
    const lay = await layoutMap(CORE_SYSTEM_MAPS[i]!);
    for (const c of host.querySelectorAll("[data-layout-h]")) {
      const h = Number(c.getAttribute("data-layout-h"));
      assert.equal((c as HTMLElement).style.height, `${h}px`, "card is clamped to its layout height");
      assert.match(c.firstElementChild!.className, /overflow-hidden/);
    }
    assert.equal(host.querySelectorAll("[data-layout-h]").length, lay.nodes.length);
    const drawn = (await layoutMap(CORE_SYSTEM_MAPS[i]!)).edges.filter((e) => !e.back).length;
    assert.equal(host.querySelectorAll("path[marker-end]").length, drawn, CORE_SYSTEM_MAPS[i]!.id);
  }
});

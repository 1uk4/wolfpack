/** Seam: useWolfChanges refetches the home thread's changes when the workspace changes. */
import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";
import React, { useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { useWolfChanges } from "./hooks.ts";

afterEach(unmountView);

describe("useWolfChanges", () => {
  it("refetches when only the workspace of the home thread changes", async () => {
    const asked: Array<string | undefined> = [];
    const backend = {
      changes: async (_w: string, _t: string, _s: unknown, ws?: string) => {
        asked.push(ws);
        return [];
      },
      changeSet: async () => ({}),
      events: async function* () {
        /* none */
      },
    } as never;
    const ids = ["home"];
    function Probe() {
      const [ws, setWs] = useState("one");
      useWolfChanges(backend, "wolfa", ids, { workspace: ws, ids });
      return <button onClick={() => setWs("two")}>switch</button>;
    }
    const m = await mountView(<Probe />, { hash: "#/x", api: {} });
    await tick(100);
    assert.deepEqual(asked, ["one"]);
    m.host.querySelector("button")!.click();
    await tick(100);
    assert.deepEqual(asked, ["one", "two"]);
  });
});

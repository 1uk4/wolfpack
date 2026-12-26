/** Seam: the docked bar's running-subagent badge (SubagentBadges) opens the subagent through the shared opener, like the sidebar row and the transcript card. Fake thread api, in a DOM. */
import { mountView, unmountView } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { SubagentBadges } = await import("./subagent-badges.tsx");
const { OpenerContext } = await import("../app/subagent-opener.ts");

afterEach(() => unmountView());

describe("subagent badge in the docked bar", () => {
  it("opens the subagent through the shared opener with the child's thread id", async () => {
    const opened: string[] = [];
    const child = {
      id: "howler/sub-x",
      title: "promote-outcome-check",
      kind: "subagent",
      parentThreadId: "howler/a",
      state: "running",
      startedAt: new Date().toISOString(),
    };
    const api = { listChildren: async () => [child] } as never;
    const opener = { openSubagent: (c: { id: string }) => void opened.push(c.id), closeSubagent: () => {} };
    const { host } = await mountView(
      <OpenerContext.Provider value={opener}>
        <SubagentBadges api={api} threadId="howler/a" busy />
      </OpenerContext.Provider>,
      { hash: "#/", api: {} },
    );
    const badge = host.querySelector('[data-testid="subagent-badge"]') as HTMLButtonElement;
    assert.equal(badge.getAttribute("aria-label"), "Open subagent promote-outcome-check");
    await act(async () => {
      badge.click();
    });
    assert.deepEqual(opened, ["howler/sub-x"]);
  });
});

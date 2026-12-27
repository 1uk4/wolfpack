import { mountView, unmountView } from "../testing/mount-view.tsx";
import { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { PanelHost, useLocalPanelState } = await import("./panel-host.tsx");
afterEach(unmountView);

const api = { wolves: { list: async () => ({ items: [{ name: "howler", status: "active" }] }) } } as never;
const views = [
  { id: "activity", label: "Activity", view: () => <p>a</p> },
  { id: "memory", label: "Memory", view: () => <p>m</p> },
];
const props = { views, open: true, onClose: () => {}, onTabChange: () => {}, layout: "side" as const };

describe("panel-host", () => {
  it("Open in Knowledge links to #/kb with the current tab and the scope's node selected", async () => {
    const m = await mountView(<PanelHost {...props} tab="memory" scope={{ wolf: "howler", feature: "f1" }} knowledgeLink />, { hash: "#/", api });
    assert.equal(m.host.querySelector("a[aria-label='Open in Knowledge']")?.getAttribute("href"), "#/kb?tab=memory&focus=thr%3Ahowler%2Ff1");
  });
  it("shows no Knowledge link unless knowledgeLink is set, and no scope control", async () => {
    const m = await mountView(<PanelHost {...props} tab="memory" scope={{ wolf: "howler" }} />, { hash: "#/", api });
    assert.equal(m.host.querySelector("a[aria-label='Open in Knowledge']"), null);
    assert.equal(m.host.querySelector("button[aria-label^='Scope:']"), null);
    assert.doesNotMatch(m.host.textContent ?? "", /Back to this thread/);
  });
  it("a thread page's local state passes the scope through and resets the tab when the thread changes", async () => {
    const seen: unknown[] = [];
    const tabs = [
      {
        id: "activity",
        label: "Activity",
        view: (p: { scope?: unknown }) => {
          seen.push(p.scope);
          return <p>a</p>;
        },
      },
      { id: "memory", label: "Memory", view: () => <p>m</p> },
    ];
    function Panel({ wolf, feature }: { wolf: string; feature?: string }) {
      const p = useLocalPanelState({ wolf, feature });
      return <PanelHost {...props} views={tabs} {...p} />;
    }
    function Page() {
      const [t, setT] = useState<{ wolf: string; feature?: string }>({ wolf: "howler", feature: "f1" });
      return (
        <>
          <button type="button" id="next" aria-label="next" onClick={() => setT({ wolf: "ranger" })} />
          <Panel {...t} />
        </>
      );
    }
    const m = await mountView(<Page />, { hash: "#/", api });
    assert.deepEqual(seen.at(-1), { wolf: "howler", feature: "f1" });
    await act(async () => {
      (m.host.querySelector("#next") as HTMLElement).click();
    });
    assert.deepEqual(seen.at(-1), { wolf: "ranger", feature: undefined });
  });
  it("is docked beside the content when wide and a right-edge sheet over it when overlay is set, with the same tabs and close button", async () => {
    const docked = await mountView(<PanelHost {...props} tab="memory" scope={{ wolf: "alpha" }} />, { hash: "#/", api });
    assert.ok(docked.host.querySelector("aside[data-layout='side']"));
    unmountView();
    const m = await mountView(<PanelHost {...props} tab="memory" scope={{ wolf: "alpha" }} overlay />, { hash: "#/", api });
    assert.equal(m.host.querySelector("aside"), null);
    assert.ok(m.host.querySelector("[role='dialog'][data-layout='side']"));
    assert.ok(m.host.querySelector("button[aria-label='Close']"));
    assert.match(m.host.textContent ?? "", /Activity/);
  });
});

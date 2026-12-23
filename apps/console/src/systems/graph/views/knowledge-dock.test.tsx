import { location, mountView, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { KnowledgeDock } = await import("./knowledge-dock.tsx");

afterEach(unmountView);

describe("Knowledge dock", () => {
  it("makes the tab row the panel header: no title text, one close button, and the selection reaches whichever tab is open", async () => {
    const seen: Array<string | undefined> = [];
    const views = [
      {
        id: "kb",
        label: "Knowledge",
        view: (p: { focusNode?: string }) => {
          seen.push(p.focusNode);
          return <p>kb body</p>;
        },
      },
      {
        id: "memory",
        label: "Memory",
        view: (p: { focusNode?: string }) => {
          seen.push(p.focusNode);
          return <p>memory body</p>;
        },
      },
    ];
    location.hash = "#/kb?tab=memory";
    const m = await mountView(<KnowledgeDock views={views} open onClose={() => {}} focusNode="ent:kb-a-1" onFocusNode={() => {}} layout="side" />, {
      hash: "#/kb?tab=memory",
      api: {} as never,
    });
    assert.equal(m.host.querySelector("h2"), null);
    assert.deepEqual(
      [...m.host.querySelectorAll("[role=tab]")].map((t) => t.textContent),
      ["Knowledge", "Memory"],
    );
    assert.equal(m.host.querySelectorAll("button[aria-label=Close]").length, 1);
    assert.match(m.host.textContent ?? "", /memory body/);
    assert.equal(seen.at(-1), "ent:kb-a-1");
  });
});

describe("Knowledge dock scope", () => {
  it("follows the selected node: All wolves with nothing, the wolf for a wolf node, wolf and feature for a feature thread; wolf nodes offer Open thread only", async () => {
    const seen: unknown[] = [];
    const views = [
      {
        id: "activity",
        label: "Activity",
        view: (p: { scope?: unknown }) => {
          seen.push(p.scope);
          return <p>a</p>;
        },
      },
    ];
    const threads = [{ id: "beta/Ab12CdE", wolf: "beta", workNode: "work:Ab12CdE" }];
    const dock = (sel: string | null) => (
      <KnowledgeDock views={views} open onClose={() => {}} focusNode={sel} onFocusNode={() => {}} layout="side" threads={threads} />
    );
    const m = await mountView(dock(null), { hash: "#/kb", api: {} as never });
    assert.deepEqual(seen.at(-1), {});
    unmountView();
    const w = await mountView(dock("wolf:beta"), { hash: "#/kb", api: {} as never });
    assert.deepEqual(seen.at(-1), { wolf: "beta" });
    assert.match(w.host.textContent ?? "", /Open thread/);
    assert.doesNotMatch(w.host.textContent ?? "", /Show beta only/);
    unmountView();
    await mountView(dock("thr:beta/Ab12CdE"), { hash: "#/kb", api: {} as never });
    assert.deepEqual(seen.at(-1), { wolf: "beta", feature: "Ab12CdE" });
    void m;
  });
});

describe("Knowledge dock tabs", () => {
  it("clicking a tab navigates to #/kb?tab=<id>, keeping the rest of the query", async () => {
    const views = [
      { id: "kb", label: "Knowledge", view: () => <p>kb body</p> },
      { id: "memory", label: "Memory", view: () => <p>memory body</p> },
    ];
    location.hash = "#/kb?focus=ent:x";
    const m = await mountView(<KnowledgeDock views={views} open onClose={() => {}} focusNode={null} onFocusNode={() => {}} layout="side" />, {
      hash: "#/kb?focus=ent:x",
      api: {} as never,
    });
    const tab = [...m.host.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Memory") as HTMLElement;
    await act(async () => tab.click());
    assert.match(location.hash, /^#\/kb\?focus=ent(:|%3A)x&tab=memory$/);
  });
});

describe("Knowledge dock on a phone", () => {
  it("renders nothing while closed and the bottom sheet with the tabs inside once open", async () => {
    const { setWide } = await import("../../../testing/dom.ts");
    setWide(false);
    const views = [
      { id: "kb", label: "Knowledge", view: () => <p>kb body</p> },
      { id: "memory", label: "Memory", view: () => <p>memory body</p> },
    ];
    await mountView(<KnowledgeDock views={views} open={false} onClose={() => {}} focusNode={null} onFocusNode={() => {}} />, {
      hash: "#/kb",
      api: {} as never,
    });
    assert.equal(document.querySelector("[role=dialog]"), null);
    unmountView();
    await mountView(<KnowledgeDock views={views} open onClose={() => {}} focusNode="ent:kb-a-1" onFocusNode={() => {}} />, { hash: "#/kb", api: {} as never });
    const dlg = document.querySelector("[role=dialog][data-layout=bottom]");
    assert.equal(dlg?.querySelector("[data-grabber]")?.getAttribute("aria-hidden"), "true");
    assert.equal(dlg?.querySelectorAll("[role=tab]").length, 2);
    assert.match(dlg?.textContent ?? "", /kb body/);
    // The tab row is the header: no separate title, but the sheet keeps its name.
    assert.equal(dlg?.querySelector("h2"), null);
    assert.equal(dlg?.getAttribute("aria-label"), "Knowledge");
    assert.equal(dlg?.querySelectorAll("button[aria-label=Close]").length, 1);
    // The tabs stay put at the top of the sheet; only the body scrolls.
    assert.equal(dlg?.querySelector("[role=tablist]")?.closest(".overflow-y-auto"), null);
  });
});

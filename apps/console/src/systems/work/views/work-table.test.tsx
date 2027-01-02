import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkPage } = await import("./index.tsx");

afterEach(unmountView);

const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const INIT = "work-alpha-Init001";
const FEAT = "work-alpha-Feat001";
const items = () => [
  row({ id: INIT, title: "Launch", kind: "initiative", stage: "plan" }),
  row({ id: FEAT, title: "Ship the console", kind: "feature", stage: "in_build", partOf: INIT, assignee: "wolf1", created: "2026-12-01" }),
  row({ id: "work-alpha-Task001", title: "Write tests", kind: "task", stage: "in_build", partOf: FEAT }),
  row({ id: "work-alpha-Feat002", title: "Second feature", kind: "feature", stage: "plan", partOf: INIT, dependsOn: [FEAT] }),
  row({ id: "work-alpha-Loose01", title: "Stray idea", kind: "idea", stage: "idea" }),
  row({ id: "work-alpha-Old0001", title: "Old one", kind: "feature", stage: "archived", graduated: "2026-10-03", partOf: INIT }),
];

function api(list: unknown[], requests: unknown[] = []) {
  return {
    workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
    threads: { list: async () => ({ items: [], next: null }) },
    work: { list: async () => ({ items: list, next: null }), listRequests: async () => ({ requests }) },
  };
}
const q = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const press = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
    await tick();
  });
};

describe("Work table", () => {
  it("shows the Needs you count in the toolbar, linking to the approvals list, only while something waits", async () => {
    const waiting = {
      items: [
        {
          key: "approval:r1",
          kind: "approval",
          raisedAt: "2026-12-01T11:00:00Z",
          headline: "graduate approval: x",
          requestId: "r1",
          workId: "work-alpha-Feat001",
          approvalKind: "graduate",
        },
      ],
      counts: { total: 1, card: 0, approval: 1, conflict: 0 },
      stale: [],
      next: null,
    };
    const m = await mountView(<WorkPage />, { hash: "#/work", api: { ...api(items()), needsYou: { list: async () => waiting } } });
    await tick();
    const link = q(q(m.host, "work-view")!, "needs-you-section") as HTMLAnchorElement | null;
    assert.ok(link, "the Needs you row is in the Work toolbar");
    assert.match(link.getAttribute("href")!, /tab=approvals/);
    assert.equal(q(link, "needs-you-count")?.textContent, "1");
    unmountView();
    const none = await mountView(<WorkPage />, {
      hash: "#/work",
      api: { ...api(items()), needsYou: { list: async () => ({ ...waiting, items: [], counts: { total: 0, card: 0, approval: 0, conflict: 0 } }) } },
    });
    await tick();
    assert.equal(q(none.host, "needs-you-section"), null);
  });

  it("writes the Assignee header in title case like Name, Status and Created", async () => {
    const m = await mountView(<WorkPage />, { hash: "#/work", api: api(items()) });
    const h = q(m.host, "work-header-assignee")!;
    assert.equal(h.textContent, "Assignee");
    assert.match(h.className, /\bnormal-case\b/);
  });

  it("starts collapsed to the initiative groups and the Inbox, and a row's chevron opens its children", async () => {
    const m = await mountView(<WorkPage />, { hash: "#/work", api: api(items()) });
    assert.ok(q(m.host, `work-row-${INIT}`));
    assert.equal(q(m.host, `work-row-${FEAT}`), null);
    assert.ok(q(m.host, "work-row-no-initiative"), "the Inbox group sits below the initiatives");
    await press(q(m.host, `work-toggle-${INIT}`)!);
    assert.ok(q(m.host, `work-row-${FEAT}`));
    const open = q(m.host, `work-open-${FEAT}`)!;
    assert.equal(open.tagName, "BUTTON");
    assert.match(open.getAttribute("aria-label")!, /^Open /);
    assert.equal(open.getAttribute("title"), "Open");
    assert.equal(open.textContent, "", "icon-only at every width");
    assert.ok(q(m.host, `work-lane-${FEAT}-work-alpha-Feat002`), "a dependency between siblings is a lane in the gutter");
  });

  it("marks an item with a request waiting for the owner as awaiting approval", async () => {
    const req = {
      id: "r1",
      workId: FEAT,
      kind: "archive",
      requestedBy: { wolf: "wolf1" },
      requestedAt: "2026-12-02T10:00:00.000Z",
      preview: null,
      target: null,
      status: "pending",
    };
    const m = await mountView(<WorkPage />, { hash: "#/work", api: api(items(), [req]) });
    await press(q(m.host, `work-toggle-${INIT}`)!);
    assert.equal(m.host.querySelectorAll('[data-testid="work-awaiting-approval"]').length, 1);
  });

  it("says so when the workspace has no work", async () => {
    const m = await mountView(<WorkPage />, { hash: "#/work", api: api([]) });
    assert.match(text(m.host), /No work in this workspace\./);
  });
});

describe("Work table in a narrow pane", () => {
  const g = globalThis as { ResizeObserver?: unknown };
  const real = g.ResizeObserver;
  afterEach(() => {
    g.ResizeObserver = real;
  });

  it("uses taller rows with lanes to match, keeps Status sortable and keeps Open in Loops", async () => {
    g.ResizeObserver = class {
      constructor(private cb: (e: unknown[]) => void) {}
      observe() {
        this.cb([{ contentRect: { width: 390 } }]);
      }
      unobserve() {}
      disconnect() {}
    };
    const loops = row({ id: "work-alpha-Loops01", title: "Loops", kind: "initiative", stage: "plan" });
    const m = await mountView(<WorkPage />, { hash: "#/work", api: api([...items(), loops]) });
    await press(q(m.host, `work-toggle-${INIT}`)!);
    assert.equal(q(m.host, `work-row-${FEAT}`)!.style.height, "60px");
    assert.equal(q(m.host, `work-lanes-${INIT}`)!.getAttribute("height"), "180");
    assert.ok(q(m.host, "work-sort-stage"), "Status can still be sorted");
    assert.ok(q(m.host, "work-row-work-alpha-Loops01")!.querySelector('a[href="#/loops"]'));
  });
});

describe("Graduate button on a table row", () => {
  const DONE = "work-alpha-Done001";
  const rows = () => [
    row({ id: INIT, title: "Launch", kind: "initiative", stage: "plan" }),
    row({ id: DONE, title: "Finished feature", kind: "feature", stage: "shipped", partOf: INIT }),
    row({ id: "work-alpha-DoneT01", title: "Its task", kind: "task", stage: "shipped", partOf: DONE }),
    row({ id: FEAT, title: "Still building", kind: "feature", stage: "in_build", partOf: INIT }),
    row({ id: "work-alpha-OpenT01", title: "Open task", kind: "task", stage: "in_build", partOf: FEAT }),
  ];
  function graduating() {
    const calls = { preview: 0, confirm: [] as unknown[] };
    const state = { graduation: { state: "none" } as Record<string, unknown>, confirmError: null as Error | null, previewError: null as Error | null };
    const preview = {
      itemId: DONE,
      kind: "feature",
      title: "Finished feature",
      domain: "alpha",
      contributions: [],
      summary: "One KB entry will be written.",
      foldedObservations: 0,
      warnings: [],
      archive: [],
      token: "tok-1",
      createdAt: "2026-12-03T10:00:00.000Z",
      readiness: { ready: true },
    };
    const a = api(rows());
    Object.assign(a.work, {
      graduationStatus: async () => state.graduation,
      previewGraduation: async () => {
        calls.preview++;
        if (state.previewError) throw state.previewError;
        state.graduation = { state: "preview_ready", preview };
        return { jobId: "j1" };
      },
      confirmGraduation: async (x: unknown) => {
        calls.confirm.push(x);
        if (state.confirmError) throw state.confirmError;
        state.graduation = {
          state: "graduated",
          jobId: "j1",
          result: { graduated: true, entries: [], archived: [DONE], lateFolded: 0, unbound: 0, closedThreads: [] },
        };
        return state.graduation;
      },
    });
    return { a, calls, state };
  }

  it("shows only on a ready row, starts the preview, opens the popover when it is ready, and Confirm sends the preview's token", async () => {
    const g = graduating();
    const m = await mountView(<WorkPage />, { hash: "#/work", api: g.a });
    await press(q(m.host, `work-toggle-${INIT}`)!);
    assert.equal(q(m.host, `work-graduate-${FEAT}`), null, "a feature still in build has no button");
    assert.equal(q(m.host, `work-graduate-${DONE}`)!.textContent, "Graduate");
    await press(q(m.host, `work-graduate-${DONE}`)!);
    assert.equal(g.calls.preview, 1);
    assert.equal(q(m.host, `work-graduate-${DONE}`)!.textContent, "Review");
    // The popover opens by itself when the preview this click started turns ready; the owner still confirms.
    assert.equal(g.calls.confirm.length, 0);
    const pop = document.body.querySelector('[role="dialog"]')!;
    assert.match(pop.textContent ?? "", /One KB entry will be written\./);
    await press(pop.querySelector("button[data-confirm]") as HTMLElement);
    assert.deepEqual(g.calls.confirm, [{ path: { id: DONE }, body: { token: "tok-1" } }]);
    assert.ok(document.body.querySelector('[role="dialog"]') === null, "the popover closes once graduated");
  });

  it("a refused preview or confirm says how to mark this device, and the button is usable again", async () => {
    const { V1ClientError } = await import("@wolfpack/client");
    const refused = () => new V1ClientError("forbidden", "only an owner device can do this", undefined, undefined, 403);
    const g = graduating();
    g.state.previewError = refused();
    const m = await mountView(<WorkPage />, { hash: "#/work", api: g.a });
    await press(q(m.host, `work-toggle-${INIT}`)!);
    const button = () => q(m.host, `work-graduate-${DONE}`) as HTMLButtonElement;
    await press(button());
    const alert = () => document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? "";
    assert.match(alert(), /This device isn't marked as yours\..*wolfpack device owner/);
    assert.deepEqual([button().textContent, button().disabled], ["Graduate", false]);
    g.state.previewError = null;
    g.state.confirmError = refused();
    await press(button());
    await press(document.body.querySelector('[role="dialog"] button[data-confirm]') as HTMLElement);
    assert.match(alert(), /This device isn't marked as yours\./);
  });

  it("a stale preview says the preview changed and keeps the popover open", async () => {
    const g = graduating();
    const { V1ClientError } = await import("@wolfpack/client");
    g.state.confirmError = new V1ClientError("preview_stale", "stale", undefined, undefined, 409);
    const m = await mountView(<WorkPage />, { hash: "#/work", api: g.a });
    await press(q(m.host, `work-toggle-${INIT}`)!);
    await press(q(m.host, `work-graduate-${DONE}`)!);
    await press(document.body.querySelector('[role="dialog"] button[data-confirm]') as HTMLElement);
    assert.match(text(document.body), /The preview changed, review it again/);
    assert.ok(document.body.querySelector('[role="dialog"]'));
  });
});

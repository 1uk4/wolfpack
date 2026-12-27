import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { NeedsYouSection } = await import("./needs-you-section.tsx");
const { NeedsYouNotify } = await import("./needs-you-notify.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
const { workLinks } = await import("../../systems/work/links.ts");

afterEach(() => {
  unmountView();
  delete (globalThis as Record<string, unknown>).Notification;
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

const card = {
  key: "card:luna:t1:c1",
  kind: "card",
  raisedAt: "2026-12-01T10:00:00Z",
  headline: "Pick a name",
  wolf: "luna",
  threadId: "t1",
  threadTitle: "Naming",
  callId: "c1",
  card: { tool: "ask", fields: [{ id: "q", kind: "text", label: "Secret question text" }] },
};
const approval = {
  key: "approval:r1",
  kind: "approval",
  raisedAt: "2026-12-01T11:00:00Z",
  headline: "graduate approval: work-wolfpack-AAAAAAA",
  requestId: "r1",
  workId: "work-wolfpack-AAAAAAA",
  approvalKind: "graduate",
};
const archiveApproval = {
  key: "approval:r2",
  kind: "approval",
  raisedAt: "2026-12-01T11:30:00Z",
  headline: "archive approval: Retire the old relay",
  requestId: "r2",
  workId: "work-wolfpack-BBBBBBB",
  approvalKind: "archive",
  title: "Retire the old relay",
};
const answer = (items: unknown[], stale: string[] = []) => ({
  items,
  counts: { total: items.length, card: 1, approval: items.length - 1, conflict: 0 },
  stale,
  next: null,
});
const threadSystem = { id: "thread", required: true, links: { item: (id: string) => `#/threads?id=${id}` } };
const workSystem = { id: "work", required: false, links: workLinks };

function fakeApi(first: unknown) {
  const state = { answer: first, approved: [] as unknown[] };
  const api = {
    needsYou: { list: async () => state.answer },
    work: {
      approveRequest: async (a: unknown) => {
        state.approved.push(a);
        return {};
      },
      rejectRequest: async () => ({}),
    },
  };
  return { api, state };
}
const section = (systems: unknown[], hidden: string[] = []) => (
  <SystemsProvider systems={systems as never} hidden={hidden as never}>
    <NeedsYouSection />
    <NeedsYouNotify />
  </SystemsProvider>
);

/** A browser Notification the test drives: `made` holds every notification shown, `asked` counts permission requests. */
function fakeNotification(permission: string) {
  const made: Array<{ title: string; body: string | undefined }> = [];
  const state = { asked: 0 };
  class N {
    static permission = permission;
    static requestPermission = async () => {
      state.asked++;
      return "granted";
    };
    onclick: unknown = null;
    constructor(title: string, o?: { body?: string }) {
      made.push({ title, body: o?.body });
    }
  }
  (globalThis as Record<string, unknown>).Notification = N;
  return { made, state };
}
const hidden = () => Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });

describe("needs-you section", () => {
  it("shows one count row linking to the Work needs-you list, with no rows or buttons", async () => {
    const m = await mountView(section([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([card, approval])).api });
    await act(async () => {
      await tick();
    });
    assert.equal(text(m.host.querySelector("[data-testid=needs-you-count]")!), "2");
    assert.equal(m.host.querySelector("[data-testid=needs-you-section]")!.getAttribute("href"), "#/work?tab=approvals");
    assert.equal(document.body.querySelectorAll("li, button").length, 0);
  });
});

describe("needs-you notifications", () => {
  it("notify a new card only while the page is hidden, with the wolf's name and none of the card text", async () => {
    const n = fakeNotification("granted");
    const f = fakeApi(answer([]));
    const m = await mountView(section([threadSystem]), { hash: "#/", api: f.api });
    f.state.answer = answer([card]);
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick(400);
    });
    assert.deepEqual(n.made, []); // visible: no notification
    hidden();
    f.state.answer = answer([card, { ...card, key: "card:luna:t2:c2", threadId: "t2", callId: "c2", headline: "Another secret" }]);
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick(400);
    });
    assert.deepEqual(n.made, [{ title: "Needs you", body: "luna" }]);
  });
});

/** Seam: AskSheet on a graduation card (the shape pagedCard builds), submitted against a fake SDK client: what reaches the hub's decide call. */
import "../../../../testing/dom.ts";
import { mountView, tick, unmountView } from "../../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { AskSheet } = await import("./ask-sheet.tsx");

const options = ["work-x-a", "work-x-b", "work-x-c"].map((value) => ({ value, label: value }));
const card = (tool: string) => ({
  tool,
  title: "Graduate 3 items?",
  meta: { wolf: "howler", via: "card" },
  fields: [{ id: "picked", kind: "multi", label: "Pick", options, min: 0 }],
  paged: true,
  steps: [{ title: "Graduate 3 items?", fields: ["picked"] }],
});
const req = (id: string, workId: string, wolf = "howler") => ({
  id,
  workId,
  kind: "graduate",
  status: "pending",
  requestedBy: { wolf },
  requestedAt: "2026-12-27T09:05:00.000Z",
});

let seq = 0;
async function submit(tool: string, picked: string[], o: { fail?: boolean } = {}) {
  const callId = `call-${++seq}`;
  const decided: string[][] = [];
  const api = {
    threads: {
      submitCard: async () => {
        if (o.fail) throw new Error("down");
        return {};
      },
      saveCardPage: async () => ({}),
      putCardNote: async () => ({}),
      getCard: async () => ({}),
    },
    work: {
      listRequests: async () => ({ requests: [req("r-a", "work-x-a"), req("r-b", "work-x-b"), req("r-c", "work-x-c"), req("r-other", "work-x-a", "other")] }),
      decideRequests: async ({ body }: { body: { decisions: { id: string }[] } }) => {
        decided.push(body.decisions.map((d) => d.id));
        return { results: body.decisions.map((d) => ({ id: d.id, ok: true })) };
      },
    },
  };
  const pending = { callId, threadId: "howler/f1", raisedAt: "2026-12-27T09:00:00.000Z", card: card(tool), draft: { picked: { value: picked } } };
  const m = await mountView(<AskSheet threadId="howler/f1" pending={pending as never} />, { hash: "#/", api });
  await act(async () => {
    (m.host.querySelector('[data-testid="ask-next"]') as HTMLButtonElement).click();
    await tick();
  });
  return decided;
}

describe("graduation card in the ask sheet", () => {
  afterEach(unmountView);

  it("approves the picked items' requests of the asking wolf, once", async () => {
    assert.deepEqual(await submit("task_graduate", ["work-x-a", "work-x-c"]), [["r-a", "r-c"]]);
  });

  it("approves nothing when the submit fails", async () => {
    assert.deepEqual(await submit("task_graduate", ["work-x-a"], { fail: true }), []);
  });

  it("approves nothing for a card that is not a graduation card", async () => {
    assert.deepEqual(await submit("ask", ["work-x-a"]), []);
  });
});

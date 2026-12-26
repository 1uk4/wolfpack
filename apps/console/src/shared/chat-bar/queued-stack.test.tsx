/** Seam: src/shared/chat-bar/queued-stack (QueuedStack): the floating stack of "Queued" rows above the bar. */
import { dom } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const { QueuedStack } = await import("./queued-stack.tsx");
const { rememberLocalBlob } = await import("../../systems/thread/model/attachments.ts");
const realUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
Object.assign(URL, { createObjectURL: () => "blob:thumb", revokeObjectURL: () => undefined });
type Rows = React.ComponentProps<typeof QueuedStack>["rows"];

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  Object.assign(URL, { createObjectURL: () => "blob:thumb", revokeObjectURL: () => undefined });
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});
const mount = async (rows: Rows, extra: Record<string, unknown> = {}) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueuedStack rows={rows} {...extra} />));
};
const row = (id: string, text: string) => ({ id, kind: "message" as const, text });
const shown = () => [...host.querySelectorAll("[data-testid=queued-row]")].map((r) => r.textContent);
void dom;

describe("QueuedStack", () => {
  it("draws nothing without rows and one row with its text and the Queued label", async () => {
    await mount([]);
    assert.equal(host.querySelector("[data-testid=queued-stack]"), null);
    await act(async () => root!.render(<QueuedStack rows={[row("a", "check the list")]} />));
    assert.deepEqual(shown(), ["check the listQueued"]);
  });

  it("shows three rows oldest first, then a '+N more' row that expands the rest", async () => {
    await mount([row("a", "one"), row("b", "two"), row("c", "three"), row("d", "four")]);
    assert.deepEqual(shown(), ["oneQueued", "twoQueued", "threeQueued"]);
    const more = host.querySelector("[data-testid=queued-more]") as HTMLElement;
    assert.equal(more.textContent, "+1 more");
    await act(async () => more.click());
    assert.equal(shown().length, 4);
    assert.equal(host.querySelector("[data-testid=queued-more]"), null);
  });

  it("lists hand-offs above queued messages outside the three-row limit, with Hand off and decline answering by call id", async () => {
    const answers: Array<[string, boolean]> = [];
    const h = (n: number) => ({ id: `handoff-c${n}`, kind: "handoff" as const, text: `work-x-${n} Title ${n}`, callId: `c${n}` });
    const rows = [row("a", "one"), row("b", "two"), row("c", "three"), h(1), h(2), h(3), h(4)];
    await mount(rows, { onHandoff: (id: string, yes: boolean) => answers.push([id, yes]) });
    assert.deepEqual(shown().slice(0, 4), ["work-x-1 Title 1Hand off", "work-x-2 Title 2Hand off", "work-x-3 Title 3Hand off", "work-x-4 Title 4Hand off"]);
    assert.equal(shown().length, 7);
    assert.equal(host.querySelector("[data-testid=queued-more]"), null);
    await act(async () => (host.querySelectorAll("[data-testid=handoff-confirm]")[1] as HTMLElement).click());
    await act(async () => (host.querySelectorAll("[aria-label='Decline hand-off']")[2] as HTMLElement).click());
    assert.deepEqual(answers, [
      ["c2", true],
      ["c3", false],
    ]);
  });

  it("labels a questionnaire row with the pages answered", async () => {
    await mount([{ id: "q", kind: "answers", text: "Questionnaire answers", pages: 3 }]);
    assert.deepEqual(shown(), ["Questionnaire answers · 3 pagesQueued"]);
  });

  it("renders a remove button only when onRemove is given and the row is removable", async () => {
    await mount([row("a", "one")]);
    assert.equal(host.querySelector("[aria-label='Remove queued message']"), null);
    const gone: string[] = [];
    await act(async () => root!.render(<QueuedStack rows={[row("a", "one")]} onRemove={(id) => gone.push(id)} />));
    assert.equal(host.querySelector("[aria-label='Remove queued message']"), null); // not acked as queued yet: nothing to withdraw
    await act(async () => root!.render(<QueuedStack rows={[{ ...row("a", "one"), removable: true }]} onRemove={(id) => gone.push(id)} />));
    await act(async () => (host.querySelector("[aria-label='Remove queued message']") as HTMLElement).click());
    assert.deepEqual(gone, ["a"]);
  });

  it("keeps a taken row mounted as leaving, then unmounts it after the exit time; with Motion off it goes at once", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await mount([row("a", "one"), row("b", "two")]);
      const first = host.querySelector("[data-testid=queued-row]");
      await act(async () => root!.render(<QueuedStack rows={[row("b", "two")]} />));
      const rows = [...host.querySelectorAll("[data-testid=queued-row]")];
      assert.deepEqual(
        rows.map((r) => [r.textContent, r.getAttribute("data-leaving")]),
        [
          ["oneQueued", "true"],
          ["twoQueued", null],
        ],
      );
      assert.equal(rows[0], first); // the same element: its class flips, so the CSS transition runs
      await act(async () => mock.timers.tick(200));
      assert.deepEqual(shown(), ["twoQueued"]);
      document.documentElement.dataset.motion = "off";
      await act(async () => root!.render(<QueuedStack rows={[]} />));
      assert.equal(host.querySelector("[data-testid=queued-stack]"), null);
    } finally {
      delete document.documentElement.dataset.motion;
      mock.timers.reset();
    }
  });

  it("a row id that comes back after leaving animates out again the next time it goes", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await mount([row("a", "one"), row("b", "two")]);
      await act(async () => root!.render(<QueuedStack rows={[row("b", "two")]} />));
      await act(async () => root!.render(<QueuedStack rows={[row("a", "one"), row("b", "two")]} />)); // "a" is back while still leaving
      assert.deepEqual(
        [...host.querySelectorAll("[data-testid=queued-row]")].map((r) => r.getAttribute("data-leaving")),
        [null, null],
      );
      await act(async () => root!.render(<QueuedStack rows={[row("b", "two")]} />));
      assert.deepEqual(
        [...host.querySelectorAll("[data-testid=queued-row]")].map((r) => [r.textContent, r.getAttribute("data-leaving")]),
        [
          ["oneQueued", "true"],
          ["twoQueued", null],
        ],
      );
    } finally {
      mock.timers.reset();
    }
  });

  it("renders the edit pencil before the remove button, only for removable rows and when onEdit is given", async () => {
    const edited: string[] = [];
    const onEdit = (id: string) => edited.push(id);
    await mount([row("a", "one")], { onEdit, onRemove: () => {} });
    assert.equal(host.querySelector("[aria-label='Edit queued message']"), null); // not acked as queued yet
    await act(async () =>
      root!.render(
        <QueuedStack
          rows={[
            { ...row("a", "one"), removable: true },
            { id: "q", kind: "answers", text: "Answers", pages: 1 },
          ]}
          onEdit={onEdit}
          onRemove={() => {}}
        />,
      ),
    );
    const pencils = host.querySelectorAll("[aria-label='Edit queued message']");
    assert.equal(pencils.length, 1); // the answers row has none
    assert.equal(pencils[0]!.getAttribute("title"), "Edit (put back in the field)");
    assert.equal(pencils[0]!.nextElementSibling?.getAttribute("aria-label"), "Remove queued message");
    await act(async () => (pencils[0] as HTMLElement).click());
    assert.deepEqual(edited, ["a"]);
  });

  it("reserves the same action-slot width on rows without buttons so the Queued labels line up", async () => {
    await mount(
      [
        { ...row("a", "one"), removable: true },
        { id: "q", kind: "answers", text: "Answers", pages: 1 },
      ],
      { onEdit: () => {}, onRemove: () => {} },
    );
    const slots = [...host.querySelectorAll("[data-testid=queued-row] > span:last-child")];
    assert.equal(slots.length, 2);
    assert.ok(slots.every((s) => s.classList.contains("w-12")));
  });

  it("draws an image-only row as thumbnails with no empty label, and a thumbnail opens its image", async () => {
    rememberLocalBlob("i1", new Blob(["x"], { type: "image/png" }));
    const open = mock.fn();
    Object.assign(window, { open });
    const att = (id: string) => ({ id, name: `${id}.png`, mimeType: "image/png", size: 1 });
    await mount([
      { ...row("a", ""), attachments: [att("i1")] },
      { ...row("b", "see this"), attachments: [att("i2")] },
    ]);
    const rows = [...host.querySelectorAll("[data-testid=queued-row]")];
    assert.equal(rows[0]!.querySelectorAll("img").length, 1);
    assert.equal(rows[0]!.querySelectorAll("span.truncate").length, 0);
    assert.equal(rows[0]!.textContent, "Queued");
    assert.equal(rows[1]!.querySelector("[data-testid=queued-file]")?.textContent, "i2.png"); // no bytes: a name chip
    assert.equal(rows[1]!.querySelector("span.truncate:not([data-testid=queued-file] *)")?.textContent, "see this");
    const thumb = rows[0]!.querySelector("[data-testid=queued-thumb]") as HTMLElement;
    assert.equal(thumb.getAttribute("aria-label"), "Open i1.png");
    act(() => thumb.click());
    assert.deepEqual(open.mock.calls[0]!.arguments, ["blob:thumb", "_blank", "noopener"]);
  });
});

after(() => Object.assign(URL, { createObjectURL: realUrl.create, revokeObjectURL: realUrl.revoke }));

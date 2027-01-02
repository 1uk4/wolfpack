import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { useFreshStart } = await import("./fresh-start.tsx");
const { RuntimeProvider } = await import("../../../shared/app/app.tsx");
const { V1ClientError } = await import("@wolfpack/client/browser");
type Api = Parameters<typeof useFreshStart>[0]["api"];

let root: Root | null = null;
const unmount = async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
};
afterEach(unmount);

const saved = new Map<string, unknown>();
const runtime = {
  client: {
    prefs: {
      read: async (k: string) => ({ value: saved.get(k) }),
      write: async (k: string, v: unknown) => void saved.set(k, v),
    },
  },
} as never;

const chat = (page: string) => [
  {
    id: "u",
    role: "user" as const,
    parts: [{ type: "text", text: "[fresh-start id=p1]" }],
  },
  {
    id: "a",
    role: "assistant" as const,
    parts: [{ type: "text", text: `=== PAGE p1 ===\n${page}\n=== END PAGE p1 ===` }],
  },
];

const divider = { id: "d", role: "assistant" as const, parts: [{ type: "data-thread-compaction", data: { reason: "fresh-start" } }] };

function Harness({ api, page, home, done }: { api: Api; page: string; home: boolean; done: boolean }) {
  const { button, row } = useFreshStart({
    api,
    id: "howler/home",
    wolf: "howler",
    home,
    messages: done ? [...chat(page), divider] : chat(page),
    busy: false,
    compacting: false,
    asked: false,
  });
  return (
    <>
      {button && <i data-testid="has-button" />}
      {row}
    </>
  );
}

let refusal = new V1ClientError("busy", "The wolf is working.");
const sent: { handoff: string; requestId: string }[] = [];
const refusing = {
  freshStartPage: async () => {},
  freshStart: async (_id: string, body: { handoff: string; requestId: string }) => {
    sent.push(body);
    throw refusal;
  },
} as unknown as Api;

const tick = () => act(() => new Promise((r) => setTimeout(r, 10)));
const render = async (page: string, home: boolean, done: boolean) => {
  await act(async () =>
    root!.render(
      <RuntimeProvider runtime={runtime}>
        <Harness api={refusing} page={page} home={home} done={done} />
      </RuntimeProvider>,
    ),
  );
  await tick();
};
const mount = async (page = "the page", home = true) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(page, home, false);
};
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text);
const press = async (text: string) => {
  await act(async () => void byText(text)!.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
  await tick();
};
const field = () =>
  Object.entries(document.querySelector("textarea")!).find(([k]) => k.startsWith("__reactProps"))![1] as { value: string; onChange(e: unknown): void };
const type = (value: string) => act(async () => field().onChange({ target: { value } }));

describe("fresh start", () => {
  it("keeps the edited page on a refusal and retries it with the same requestId", async () => {
    saved.clear();
    await mount();
    await press("Open page");
    assert.match(document.body.textContent!, /No notes on finished subjects were written\./);
    await type("edited");
    await press("Start");
    assert.match(document.body.textContent!, /The wolf is working\. Your page is kept\./);
    refusal = new V1ClientError("timeout", "no answer");
    await press("Start");
    assert.match(document.body.textContent!, /may still be working/);
    assert.deepEqual(sent, [
      { handoff: "edited", requestId: "fresh-p1" },
      { handoff: "edited", requestId: "fresh-p1" },
    ]);
    assert.equal(field().value, "edited");
    await render("the page", true, true);
    assert.equal(document.querySelector("textarea") !== null, false);
  });

  it("does not offer Start for a page over 9,000 characters, and cuts nothing", async () => {
    saved.clear();
    await mount("x".repeat(9001));
    await press("Open page");
    assert.equal(byText("Start")!.disabled, true);
    assert.match(document.body.textContent!, /9,001 of 9,000 characters/);
  });

  it("brings an edited page back after a remount, and a cancelled one stays gone", async () => {
    saved.clear();
    await mount();
    await press("Open page");
    await type("mine");
    await unmount();
    await mount();
    await press("Open page");
    assert.equal(field().value, "mine");
    await press("Cancel");
    assert.equal(document.querySelector('[data-testid="fresh-start-row"]') !== null, false);
    await unmount();
    await mount();
    assert.equal(byText("Open page") !== undefined, false);
  });

  it("shows a page the wolf wrote again, but never over the owner's edits", async () => {
    saved.clear();
    await mount();
    await press("Open page");
    await render("written again", true, false);
    assert.equal(field().value, "written again");
    await type("mine");
    assert.doesNotMatch(document.body.textContent!, /wrote the page again/);
    await render("a third time", true, false);
    await type("mine too");
    assert.equal(field().value, "mine too");
    assert.match(document.body.textContent!, /howler wrote the page again after your edits/);
  });

  it("offers no button or page outside the home thread", async () => {
    saved.clear();
    await mount("the page", false);
    assert.equal(document.querySelector('[data-testid="has-button"]') !== null, false);
    assert.equal(byText("Open page") !== undefined, false);
  });
});

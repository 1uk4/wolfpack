import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, useState } from "react";
import { V1ClientError } from "@wolfpack/client";
import { assertSectionText } from "@wolfpack/kb-core/section-edit";

const { MakeLoopAction } = await import("./views/make-loop.tsx");

afterEach(unmountView);

const view = <MakeLoopAction id="work-alpha-Task001" title="T" domain="alpha" disabled={false} />;
const mount = (listLoops: () => Promise<unknown>) => mountView(view, { hash: "#/work", api: { work: { listLoops } } });

describe("Make it a loop when the loops list cannot load", () => {
  it("shows no button when the hub does not serve loops (404)", async () => {
    const m = await mount(async () => {
      throw new V1ClientError("not_found", "no such route", undefined, undefined, 404);
    });
    assert.equal(button(m.host, /Make it a loop/), undefined);
  });

  it("shows the reason in the sheet, not an endless loader, when the list fails otherwise", async () => {
    const m = await mount(async () => {
      throw new V1ClientError("server_error", "disk full", undefined, undefined, 500);
    });
    await act(async () => {
      button(m.host, /Make it a loop/)!.click();
      await tick();
    });
    assert.match(text(document.body), /Could not load the time zone: disk full/);
    assert.doesNotMatch(text(document.body), /Loading the time zone/);
  });
});

// The body the store writes for a new item (kb-store work-store.ts, no body given).
const STARTER = "\n# T\n\n## Plan\n\n## Notes\n";

async function type(el: Element, value: string) {
  // linkedom has no oninput, so React's onChange for a textarea runs its fallback: focus, then a key event.
  Object.assign(el, { attachEvent() {}, detachEvent() {} });
  Object.defineProperty(el, "value", { value, writable: true, configurable: true });
  await act(async () => {
    el.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    el.dispatchEvent(new window.Event("keyup", { bubbles: true }));
    await tick();
  });
}

/** Opens the sheet on an item with this body; the fake hub refuses section text as the real one does. */
async function openFor(body: string) {
  const writes: Record<string, unknown>[] = [];
  const api = {
    work: {
      listLoops: async () => ({ timezone: "UTC", items: [] }),
      get: async () => ({ item: {}, etag: "e", body }),
      update: async (a: { body: { section?: { text: string } } }) => {
        if (a.body.section) assertSectionText(a.body.section.text);
        writes.push(a.body);
        return {};
      },
    },
  };
  await mountView(<MakeLoopAction id="work-alpha-Task001" title="T" domain="alpha" prompt={body} disabled={false} />, { hash: "#/work", api });
  await act(async () => {
    button(document.body, /Make it a loop/)!.click();
    await tick();
  });
  const field = () => document.body.querySelector("textarea");
  const makeLoop = () => button(document.body, /Make loop/)!;
  const submit = () =>
    act(async () => {
      document.body.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await tick();
    });
  return { writes, field, makeLoop, submit };
}

describe("Make it a loop: the prompt", () => {
  it("starts empty for an item with only the starter text, and makes no loop until one is written", async () => {
    const m = await openFor(STARTER);
    assert.equal(m.field()?.value, "");
    assert.equal(m.makeLoop().disabled, true);
    assert.match(text(document.body), /Write the prompt the wolf runs/);
    await m.submit();
    assert.deepEqual(m.writes, []);
  });

  it("keeps an existing Prompt section and writes no prompt", async () => {
    const m = await openFor(`${STARTER}\n## Prompt\n\nRead the inbox.\n`);
    assert.equal(m.field(), null);
    assert.match(text(document.body), /Read the inbox\./);
    await m.submit();
    assert.deepEqual(
      m.writes.map((w) => Object.keys(w)),
      [["schedule"], ["loop"]],
    );
  });

  it("carries the owner's text and headings over with smaller headings", async () => {
    const m = await openFor("\n# T\n\nRead the inbox.\n\n## Plan\n\n1. Sort it\n\n## Later\n\n## Notes\n\n## Record\n\n- 10:00 [hub·note] made\n");
    await m.submit();
    assert.deepEqual(m.writes[0], { section: { name: "Prompt", text: "Read the inbox.\n\n#### Plan\n\n1. Sort it\n\n#### Later" } });
  });

  it("carries fenced code over untouched, also lines that look like the title or an empty section", async () => {
    const code = "```sh\n# T\n## Plan\n\n## Notes\n```";
    const m = await openFor(`\n# T \n\nRun this:\n\n${code}\n`);
    await m.submit();
    assert.deepEqual(m.writes[0], { section: { name: "Prompt", text: `Run this:\n\n${code}` } });
  });

  it("reloads loops after a half-done save, and the retry goes through", async () => {
    let body = "\n# T\n\nRead the inbox.\n";
    let lists = 0;
    let failCap = true;
    const writes: string[] = [];
    const api = {
      work: {
        listLoops: async () => (lists++, { timezone: "UTC", items: [] }),
        get: async () => ({ item: {}, etag: "e", body }),
        update: async (a: { body: { section?: { text: string }; schedule?: unknown } }) => {
          if (a.body.schedule && failCap) throw new Error("hub said no");
          if (a.body.section) body += `\n## Prompt\n\n${a.body.section.text}\n`;
          writes.push(Object.keys(a.body)[0]!);
          return {};
        },
      },
    };
    await mountView(<MakeLoopAction id="work-alpha-Task001" title="T" domain="alpha" prompt={body} disabled={false} />, { hash: "#/work", api });
    await act(async () => {
      button(document.body, /Make it a loop/)!.click();
      await tick();
    });
    const submit = () =>
      act(async () => {
        document.body.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        await tick();
      });
    const before = lists;
    await submit();
    assert.match(text(document.body), /Saving the time cap failed: hub said no/);
    assert.ok(lists > before, "loops are read again");
    failCap = false;
    await submit();
    assert.deepEqual(writes, ["section", "schedule", "loop"]);
  });

  it("says in plain words what to change when a typed prompt has a large heading", async () => {
    const m = await openFor(STARTER);
    await type(m.field()!, "## Do this");
    assert.match(text(document.body), /Start heading lines with ### instead of # or ##/);
    assert.equal(m.makeLoop().disabled, true);
  });

  it("keeps the typed text visible when the item got another prompt meanwhile, and once when it is the same text", async () => {
    let body = STARTER;
    let arrive: (body: string) => void = () => {};
    const api = {
      work: {
        listLoops: async () => ({ timezone: "UTC", items: [] }),
        get: async () => ({ item: {}, etag: "e", body }),
        update: async () => ({}),
      },
    };
    function Page() {
      const [prompt, setPrompt] = useState(STARTER);
      arrive = setPrompt;
      return <MakeLoopAction id="work-alpha-Task001" title="T" domain="alpha" prompt={prompt} disabled={false} />;
    }
    await mountView(<Page />, { hash: "#/work", api });
    await act(async () => {
      button(document.body, /Make it a loop/)!.click();
      await tick();
    });
    await type(document.body.querySelector("textarea")!, "My own words.");
    body = `${STARTER}\n## Prompt\n\nTheirs.\n`;
    await act(async () => {
      document.body.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await tick();
    });
    assert.match(text(document.body), /Someone else added a prompt/);
    await act(async () => arrive(body));
    assert.match(text(document.body), /Prompt on this itemTheirs\./);
    assert.match(text(document.body), /Your text \(not saved\)/);
    const mine = document.body.querySelector("textarea")!;
    // linkedom keeps a controlled textarea's text in defaultValue only.
    assert.equal((mine as HTMLTextAreaElement).defaultValue, "My own words.");
    assert.ok(mine.hasAttribute("readOnly"));
    await act(async () => arrive(`${STARTER}\n## Prompt\n\nMy own words.\n`));
    assert.ok(document.body.querySelector("textarea") === null);
  });
});

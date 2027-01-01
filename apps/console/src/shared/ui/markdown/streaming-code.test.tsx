import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

const { highlighter } = await import("./streaming-code.tsx");
const { MessageResponse } = await import("../message.tsx");
const { TranscriptCode } = await import("../../../systems/thread/views/cards/mermaid-block.tsx");

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 600 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  assert.equal(ok(), true, "condition not reached");
};
const LINE = '[data-streamdown="code-block-body"] code > span';
const tokens = (el: Element) =>
  [...el.querySelectorAll(LINE)].map((line) =>
    [...line.querySelectorAll("span")].map((s) => [s.textContent, s.getAttribute("style")?.replace(/--[\w-]+:;/g, "")]),
  );
const coloured = (el: Element, text: string) =>
  [...el.querySelectorAll('[data-streamdown="code-block-body"] code > span')]
    .filter((line) => line.textContent?.includes(text))
    .some((line) => new Set([...line.querySelectorAll("span")].map((s) => s.getAttribute("style"))).size > 1);
const pending = (el: Element) => el.querySelector('[data-testid="mermaid-pending"]') !== null;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  mock.restoreAll();
});

const lines = (n: number, name: string) => Array.from({ length: n }, (_, i) => `const ${name}${i} = ${i};`);

async function mount() {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  const show = async (md: string, running: boolean) => {
    await act(async () => {
      root!.render(
        <MessageResponse running={running} components={{ code: TranscriptCode }}>
          {md}
        </MessageResponse>,
      );
    });
  };
  await show("```ts\nconst warm = 0;\n```", false);
  await until(() => coloured(el, "warm"));
  return { el, show };
}

async function wholeBlock(code: string, needle: string) {
  const el = document.body.appendChild(document.createElement("div"));
  const other = createRoot(el);
  await act(async () => void other.render(<MessageResponse>{"```ts\n" + code + "\n```"}</MessageResponse>));
  await until(() => coloured(el, needle));
  const seen = tokens(el);
  act(() => other.unmount());
  el.remove();
  return seen;
}

const indent = (src: string[], by: string) => src.map((l) => by + l).join("\n");

describe("streaming code", () => {
  it("colours every line, the one being written included, as the whole block would be", async () => {
    const { el, show } = await mount();
    const code = "const head = `one\ntwo`;\n/* a\nb */\nexport const tail = 12";
    for (const cut of [10, 18, 23, 31, code.length]) {
      await show("```ts\n" + code.slice(0, cut), true);
      await until(
        () =>
          tokens(el)
            .map((line) => line.map(([text]) => text).join(""))
            .join("\n") === code.slice(0, cut).trimEnd(),
      );
      assert.deepEqual(tokens(el), await wholeBlock(code.slice(0, cut).trimEnd(), "const"), code.slice(0, cut));
    }
  });

  for (const [name, end, running] of [
    ["closes while the reply goes on", "\n```\n\nand then", true],
    ["is left open when the reply stops", "", false],
  ] as const) {
    it(`does not highlight the whole block again when it ${name}`, async () => {
      const { el, show } = await mount();
      const body = lines(12, running ? "closed" : "stopped").join("\n");
      await show("```ts\n" + body, true);
      await until(() => coloured(el, "11 = 11"));
      const results: unknown[] = [];
      const real = highlighter.highlight;
      mock.method(highlighter, "highlight", (...args: Parameters<typeof real>) => {
        const result = real(...args);
        if (!args[2]) results.push(result);
        return result;
      });
      await show("```ts\n" + body + end, running);
      await until(() => results.length > 0);
      assert.ok(results.every((result) => result !== null));
      assert.equal(coloured(el, "11 = 11"), true);
    });
  }

  for (const [name, tag, head, pad] of [
    ["a list", "inlist", "1. one\n\n   ```ts\n   const firstinlist = 1;\n   ```\n\n2. two\n\n   ```ts\n", "   "],
    ["a quote", "inquote", "> ```ts\n> const firstinquote = 1;\n> ```\n>\n> ```ts\n", "> "],
  ] as const) {
    it(`keeps a closed fence coloured while another is open in ${name}`, async () => {
      const { el, show } = await mount();
      const src = lines(11, tag);
      await show(head + indent(src.slice(0, 1), pad), true);
      await until(() => coloured(el, `first${tag} `));
      await show(head + indent(src, pad), true);
      await until(() => coloured(el, `${tag}10 `));
      assert.equal(coloured(el, `first${tag} `), true);
    });
  }

  it("colours a closed fence in full once an identical open one grows past it", async () => {
    const { el, show } = await mount();
    const src = lines(11, "twin");
    const head = "1. one\n\n   ```ts\n" + indent(src, "   ") + "\n   ```\n\n2. two\n\n   ```ts\n";
    await show(head + indent(src, "   "), true);
    await show(head + indent([...src, "const more = 1;"], "   "), true);
    await until(() => coloured(el, "twin10 ") && coloured(el, "more "));
  });

  it("keeps a mermaid diagram while a later fence in the same list is open", async () => {
    const { el, show } = await mount();
    const head = "1. one\n\n   ```mermaid\n   graph TD; A-->B\n   ```\n\n2. two";
    await show(head, true);
    await until(() => !pending(el));
    await show(head + "\n\n   ```ts\n   const after = 1;", true);
    assert.equal(pending(el), false);
  });
});

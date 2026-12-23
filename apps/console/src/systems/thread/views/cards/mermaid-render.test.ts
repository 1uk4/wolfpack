/** Seam: src/systems/thread/views/cards/mermaid-render (renderMermaid): lazy library load, theme from the root's variables, strict settings, fresh ids. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const vars: Record<string, string> = { "--background": "bg1", "--foreground": "fg1", "--border": "bd1", "--primary": "pr1", "--card": "cd1" };
Object.assign(globalThis, {
  document: dom.document,
  getComputedStyle: () => ({ getPropertyValue: (n: string) => vars[n] ?? "" }),
});

const { renderMermaid, setMermaidLoader, MERMAID_FONT_SIZE } = await import("./mermaid-render.ts");

let loads = 0;
const inits: Record<string, unknown>[] = [];
const ids: string[] = [];
const lib = {
  initialize: (c: Record<string, unknown>) => void inits.push(c),
  render: async (id: string, source: string) => {
    ids.push(id);
    if (source.includes("bad")) throw new Error("Parse error on line 1");
    return { svg: `<svg>${source}</svg>` };
  },
};
beforeEach(() => {
  loads = 0;
  inits.length = 0;
  ids.length = 0;
  setMermaidLoader(async () => {
    loads++;
    return lib;
  });
});

describe("renderMermaid", () => {
  it("loads the library once however many renders follow, and retries after a failed import", async () => {
    assert.equal(loads, 0);
    await renderMermaid("a");
    await renderMermaid("b");
    assert.equal(loads, 1);
    let tries = 0;
    setMermaidLoader(async () => {
      if (tries++ === 0) throw new Error("offline");
      return lib;
    });
    await assert.rejects(renderMermaid("a"), /offline/);
    assert.equal(await renderMermaid("a"), "<svg>a</svg>");
  });
  it("mints a different element id per call", async () => {
    await renderMermaid("a");
    await renderMermaid("a");
    assert.notEqual(ids[0], ids[1]);
  });
  it("rejects with Mermaid's message on a syntax error", async () => {
    await assert.rejects(renderMermaid("bad"), /Parse error/);
  });
  it("passes strict security, size 16, the base theme, and the root's theme values, re-read each time", async () => {
    await renderMermaid("a");
    const first = inits[0] as { securityLevel: string; fontSize: number; theme: string; themeVariables: Record<string, string> };
    assert.equal(first.securityLevel, "strict");
    assert.equal(first.fontSize, MERMAID_FONT_SIZE);
    assert.equal(MERMAID_FONT_SIZE, 16);
    assert.equal(first.theme, "base");
    assert.equal(first.themeVariables.primaryColor, "cd1");
    assert.equal(first.themeVariables.lineColor, "bd1");
    assert.equal(first.themeVariables.textColor, "fg1");
    assert.equal(first.themeVariables.edgeLabelBackground, "bg1");
    vars["--border"] = "bd2";
    delete vars["--card"];
    await renderMermaid("a");
    const second = inits[1] as { themeVariables: Record<string, string> };
    assert.equal(second.themeVariables.lineColor, "bd2");
    assert.equal(second.themeVariables.primaryColor, "bg1");
  });
});

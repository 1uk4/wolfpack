/**
 * Seam: model/tool-parse (pure parsers), model/tool-rows labels, and views/tool-views through ToolRow's artifact hook.
 * Written fresh from the R3 spec (rich read/ls/find/grep views).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseToolView } from "./tool-parse.ts";
import { toolLabel, renderItems } from "./tool-rows.ts";
import { ToolRow } from "../views/tool-row.tsx";
import { richArtifact } from "../views/tool-views/index.tsx";

describe("parseToolView", () => {
  it("read: path, line range from offset, language from the extension", () => {
    const v = parseToolView("read", { path: "src/a.ts", offset: 10 }, "one\ntwo\nthree\n");
    assert.deepEqual(v, { kind: "read", path: "src/a.ts", start: 10, end: 12, language: "typescript", lines: ["one", "two", "three"] });
  });

  it("ls: entries with directories marked by a trailing slash", () => {
    assert.deepEqual(parseToolView("ls", { path: "." }, "src/\npackage.json\n"), {
      kind: "ls",
      entries: [
        { name: "src", dir: true },
        { name: "package.json", dir: false },
      ],
    });
  });

  it("find: the matched paths", () => {
    assert.deepEqual(parseToolView("find", { pattern: "*.ts" }, "a/b.ts\nc.ts"), { kind: "find", paths: ["a/b.ts", "c.ts"] });
  });

  it("grep: hits grouped by file with line numbers, context lines flagged", () => {
    const v = parseToolView("grep", { pattern: "foo" }, "a.ts:3: foo()\na.ts-4- bar\nb.ts:10: foo = 1\na.ts:20: foo2");
    assert.deepEqual(v, {
      kind: "grep",
      hitCount: 3,
      files: [
        {
          path: "a.ts",
          hits: [
            { line: 3, text: "foo()", context: false },
            { line: 4, text: "bar", context: true },
            { line: 20, text: "foo2", context: false },
          ],
        },
        { path: "b.ts", hits: [{ line: 10, text: "foo = 1", context: false }] },
      ],
    });
  });

  it("returns null for output it cannot read", () => {
    assert.equal(parseToolView("grep", { pattern: "x" }, "this is not grep output"), null);
    assert.equal(parseToolView("read", {}, "text"), null);
    assert.equal(parseToolView("ls", {}, { weird: 1 }), null);
    assert.equal(parseToolView("bash", {}, "x"), null);
  });
});

describe("rich tool views", () => {
  const part = (name: string, input: unknown, output: unknown) => ({ type: `tool-${name}`, toolCallId: "c", state: "output-available", input, output });

  it("renders a grouped grep card in a ToolRow and falls back to the generic output when unparseable", () => {
    const good = part("grep", { pattern: "foo" }, "a.ts:3: foo()");
    const art = richArtifact(good);
    assert.ok(art);
    const html = renderToStaticMarkup(<ToolRow entry={{ callId: "c", name: "grep", summary: "foo", status: "done", result: "x" }} artifact={art} />);
    assert.match(html, /a\.ts/);
    assert.match(html, />3</);
    assert.equal(richArtifact(part("grep", {}, "garbage")), undefined);
  });

  it("collapses long read output with a 44px show-more control and scrolls code inside its own box", () => {
    const out = Array.from({ length: 40 }, (_, i) => `row ${i}`).join("\n");
    const art = richArtifact(part("read", { path: "x.txt" }, out))!;
    const html = renderToStaticMarkup(<ToolRow entry={{ callId: "c", name: "read", summary: "x.txt", status: "done", result: out }} artifact={art} />);
    assert.match(html, /show more/);
    assert.match(html, /min-h-11/);
    assert.match(html, /overflow-x-auto/);
    assert.doesNotMatch(html, /row 39/);
  });
});

describe("running labels and keys", () => {
  it("file tools read present tense while running and past tense when done; others say Working…", () => {
    assert.equal(toolLabel("read", "running"), "Reading a file…");
    assert.equal(toolLabel("ls", "running"), "Listing a directory…");
    assert.equal(toolLabel("find", "running"), "Finding files…");
    assert.equal(toolLabel("grep", "running"), "Searching file contents…");
    assert.equal(toolLabel("bash", "running"), "Working…");
    assert.equal(toolLabel("read", "done"), "Read a file");
    assert.equal(toolLabel("bash", "done"), null);
  });

  it("repeated call ids get unique keys", () => {
    const p = (i: number) => ({ type: "tool-read", toolCallId: "call_0", state: "output-available", input: { path: `${i}` }, output: "o" });
    const items = renderItems([{ type: "step-start" }, p(1), { type: "text", text: "t" }, p(2)], false);
    const keys = items.flatMap((i) => (i.kind === "tool" ? [i.key] : []));
    assert.deepEqual(keys, ["call_0", "call_0#1"]);
  });
});

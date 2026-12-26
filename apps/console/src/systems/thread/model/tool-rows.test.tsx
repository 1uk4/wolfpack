/**
 * Seam: model/tool-rows (pure render entries, groups), model/thread-cards (cards of a thread record) and views/ToolRow.
 * Ported from the owner's tests/components/thread/tool-rows.test.tsx; the session-model cases became projection cases.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolGroup, ToolRow, truncateResult } from "../views/tool-row.tsx";
import { renderItems, runOpen, stripCd, summarizeArgs, summarizeGroup, toolEntryOf } from "./tool-rows.ts";
import { cardsOfThread, foldCardEvent } from "./thread-cards.ts";
import { projectMessages } from "./project.ts";
import { emptyThreadView } from "./index.ts";

const LONG = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
const at = "2026-01-01T00:00:00.000Z";

describe("tool rows from a projected thread", () => {
  it("a reloaded turn renders rows and groups in text order, with no separators", () => {
    const messages = [
      {
        id: "entry-2",
        role: "assistant",
        text: "Binding it.\n\nDone.",
        at,
        tools: [
          { callId: "c1", name: "bash", args: { command: "ls -la" }, result: LONG, isError: false, textOffset: 0 },
          { callId: "c2", name: "task_bind", args: { id: "work-1" }, result: "bound", isError: false, textOffset: 11 },
          { callId: "c3", name: "read", args: { path: "/nope" }, result: "ENOENT", isError: true, textOffset: 11 },
        ],
      },
    ] as never;
    const parts = projectMessages({ ...emptyThreadView, messages, live: null })[0]!.parts;
    const items = renderItems(parts, false);
    assert.deepEqual(
      items.map((i) => i.kind),
      ["tool", "text", "group", "text"],
    );
    const group = items[2]!;
    assert.equal(group.kind === "group" && group.key, "group:c2");
    const tools = items.flatMap((i) => (i.kind === "group" ? i.entries : i.kind === "tool" ? [i.entry] : []));
    assert.deepEqual(
      tools.map((t) => [t.name, t.summary, t.status, t.result === LONG ? "LONG" : t.result]),
      [
        ["bash", "ls -la", "done", "LONG"],
        ["task_bind", "work-1", "done", "bound"],
        ["read", "/nope", "error", "ENOENT"],
      ],
    );
  });

  it("empty or whitespace thinking renders nothing; real thinking stays", () => {
    const parts = [
      { type: "step-start" },
      { type: "reasoning", text: "" },
      { type: "reasoning", text: "  \n" },
      { type: "tool-bash", toolCallId: "c", state: "input-available", input: { command: "x" } },
      { type: "step-start" },
      { type: "reasoning", text: "hmm" },
      { type: "text", text: "ok" },
    ];
    assert.deepEqual(
      renderItems(parts, false).map((i) => i.kind),
      ["tool", "reasoning", "text"],
    );
    // the streaming placeholder (empty LAST part) keeps its row
    assert.deepEqual(
      renderItems([{ type: "step-start" }, { type: "reasoning", text: "" }], true).map((i) => i.kind),
      ["reasoning"],
    );
    assert.deepEqual(renderItems([{ type: "step-start" }, { type: "reasoning", text: "" }], false), []);
  });
});

describe("tool rows: summaries and statuses", () => {
  it("summaries", () => {
    assert.equal(summarizeArgs("bash", { command: "a\n  b" }), "a b");
    assert.equal(summarizeArgs("bash", { command: "x".repeat(300) }).length, 100);
    assert.equal(summarizeArgs("edit", { path: "a.ts", oldText: "x" }), "a.ts");
    assert.equal(summarizeArgs("task_update", { id: "work-9", body: "zzz" }), "work-9");
    assert.equal(summarizeArgs("task_create", { title: "T", kind: "task" }), "T");
    assert.equal(summarizeArgs("weird", { n: 1, q: "first" }), "first");
    assert.equal(summarizeArgs("weird", undefined), "");
  });

  it("statuses", () => {
    const p = { type: "tool-bash", toolCallId: "c", input: {} };
    assert.equal(toolEntryOf({ ...p, state: "input-streaming" }).status, "running");
    assert.equal(toolEntryOf({ ...p, state: "output-available", output: "o" }).status, "done");
    assert.equal(toolEntryOf({ ...p, state: "output-error", errorText: "e" }).status, "error");
    assert.equal(toolEntryOf({ ...p, state: "input-available" }).status, "pending");
  });

  it("strips a leading cd <path> && / ;", () => {
    assert.equal(stripCd("cd /home/dev/wt/howler-dev && npm test"), "npm test");
    assert.equal(stripCd("cd /a/b; ls -la"), "ls -la");
    assert.equal(stripCd('cd "/a b/c" && git status'), "git status");
    assert.equal(stripCd("cd /a && cd /b && make"), "make");
    assert.equal(stripCd("ls && cd /a"), "ls && cd /a");
    assert.equal(stripCd("cd /only"), "cd /only");
    assert.equal(stripCd("cd /a;cd /b; ls"), "ls");
    assert.equal(stripCd("cd /a\\ b && ls"), "ls");
  });
});

describe("tool-row", () => {
  it("is a collapsed one-liner with name, summary and status; the result is truncated", () => {
    const entry = { callId: "c1", name: "bash", summary: "ls -la", status: "done" as const, result: LONG };
    const html = renderToStaticMarkup(<ToolRow entry={entry} />);
    assert.match(html, /data-testid="tool-row"/);
    assert.doesNotMatch(html, /<details[^>]* open/);
    assert.match(html, /ls -la/);
    assert.match(html, />done</);
    assert.match(html, /show more/);
    assert.doesNotMatch(html, /line 39/);
    assert.equal(truncateResult(LONG).truncated, true);
    assert.equal(truncateResult("short").truncated, false);
  });

  it("keeps the header on one line: label never wraps, only the summary truncates (single and group)", () => {
    const e = { callId: "c", name: "bash", summary: "npm run build --workspaces", status: "done" as const, result: "ok" };
    const single = renderToStaticMarkup(<ToolRow entry={e} />);
    const group = renderToStaticMarkup(<ToolGroup entries={[e, { ...e, callId: "d" }]}>x</ToolGroup>);
    for (const html of [single, group]) {
      assert.match(html, /<summary class="[^"]*\bflex\b[^"]*\bmin-w-0\b/);
      assert.doesNotMatch(html, /<summary class="[^"]*flex-wrap/);
      assert.match(
        html,
        /<span class="[^"]*\bshrink-0\b[^"]*\bwhitespace-nowrap\b[^"]*">(BASH|bash)[^<]*<\/span>|data-testid="tool-group-counts" class="[^"]*\bshrink-0\b[^"]*\bwhitespace-nowrap\b/,
      );
      assert.match(html, /<span class="min-w-0 flex-1 truncate font-mono[^"]*">npm run build/);
    }
  });

  it("marks an error and shows the spinner while running", () => {
    const err = renderToStaticMarkup(<ToolRow entry={{ callId: "c", name: "read", summary: "/x", status: "error", result: "ENOENT" }} />);
    assert.match(err, /text-red-600 dark:text-red-400/);
    assert.match(err, /ENOENT/);
    const run = renderToStaticMarkup(<ToolRow entry={{ callId: "c", name: "bash", summary: "sleep", status: "running" }} />);
    assert.match(run, /data-testid="braille-spinner"/);
    assert.match(run, />running</);
  });

  it("shows the full command in the expanded view, even when the summary drops the cd prefix", () => {
    const entry = toolEntryOf({ type: "tool-bash", toolCallId: "c", state: "output-available", input: { command: "cd /w && npm test" }, output: "ok" });
    assert.equal(entry.summary, "npm test");
    assert.match(renderToStaticMarkup(<ToolRow entry={entry} />), /data-testid="tool-row-command"[^>]*>cd \/w &amp;&amp; npm test</);
  });

  it("lets a result-card renderer replace the generic output for a settled call", () => {
    const entry = { callId: "c", name: "read", summary: "a.md", status: "done" as const, result: "BODY" };
    const part = { type: "tool-read", toolCallId: "c", state: "output-available" as const, input: { path: "a.md" }, output: "BODY" };
    const html = renderToStaticMarkup(<ToolRow entry={entry} artifact={{ Renderer: ({ part: p }) => <i data-card={p.toolCallId} />, part }} />);
    assert.match(html, /data-card="c"/);
    assert.doesNotMatch(html, /data-testid="tool-row-output"/);
  });
});

describe("tool groups", () => {
  const call = (id: string, name: string, state: string, input: unknown = { command: id }) => ({
    type: `tool-${name}`,
    toolCallId: id,
    state,
    input,
    output: "o",
    errorText: "e",
  });

  it("a run of consecutive calls becomes one group; a single call stays a row", () => {
    const items = renderItems(
      [
        { type: "step-start" },
        call("a", "bash", "output-available"),
        call("b", "read", "output-available", { path: "x" }),
        { type: "text", text: "hi" },
        call("c", "bash", "output-available"),
      ],
      false,
    );
    assert.deepEqual(
      items.map((i) => i.kind),
      ["group", "text", "tool"],
    );
  });

  it("empty thinking does not split a group; real thinking and text do", () => {
    const run = (mid: Array<Record<string, unknown>>) =>
      renderItems([{ type: "step-start" }, call("a", "bash", "output-available"), ...mid, call("b", "bash", "output-available")] as never, false).map(
        (i) => i.kind,
      );
    assert.deepEqual(run([{ type: "step-start" }, { type: "reasoning", text: "" }]), ["group"]);
    assert.deepEqual(run([{ type: "step-start" }, { type: "reasoning", text: "thinking" }]), ["tool", "reasoning", "tool"]);
    assert.deepEqual(run([{ type: "step-start" }, { type: "text", text: "t" }]), ["tool", "text", "tool"]);
  });

  it("summary: counts in first-seen order, latest/running call, status precedence", () => {
    const e = (name: string, status: "running" | "done" | "error" | "pending", summary: string) => ({ callId: summary, name, summary, status });
    const s = summarizeGroup([e("bash", "done", "1"), e("read", "done", "2"), e("bash", "running", "3"), e("bash", "done", "4")]);
    assert.deepEqual(s.counts, [
      { name: "bash", count: 3 },
      { name: "read", count: 1 },
    ]);
    assert.equal(s.status, "running");
    assert.equal(s.latest.summary, "3");
    assert.equal(summarizeGroup([e("bash", "done", "1"), e("bash", "error", "2")]).status, "done");
    assert.equal(summarizeGroup([e("bash", "error", "1"), e("bash", "done", "2")]).errors, 1);
    assert.equal(summarizeGroup([e("bash", "error", "1"), e("bash", "error", "2")]).status, "error");
    assert.equal(summarizeGroup([e("bash", "pending", "1"), e("bash", "pending", "2")]).status, "pending");
  });

  it("expand state survives a lone row growing into a group", () => {
    const open = { c1: true };
    assert.equal(runOpen(open, "group:c1", "c1"), true);
    assert.equal(runOpen({ ...open, "group:c1": false }, "group:c1", "c1"), false);
    assert.equal(runOpen({}, "group:c1", "c1"), false);
    const entry = { callId: "c1", name: "bash", summary: "x", status: "done" as const };
    assert.match(renderToStaticMarkup(<ToolRow entry={entry} open />), /<details[^>]* open/);
    assert.doesNotMatch(renderToStaticMarkup(<ToolRow entry={entry} open={false} />), /<details[^>]* open/);
  });

  it("ToolGroup renders counts, latest summary and status, with a partial failure not red", () => {
    const entries = [
      { callId: "a", name: "bash", summary: "one", status: "done" as const },
      { callId: "b", name: "bash", summary: "two", status: "done" as const },
      { callId: "c", name: "read", summary: "/x", status: "error" as const },
    ];
    const html = renderToStaticMarkup(
      <ToolGroup entries={entries}>
        {entries.map((en) => (
          <ToolRow key={en.callId} entry={en} />
        ))}
      </ToolGroup>,
    );
    assert.match(html, /bash ×2 · read/);
    assert.match(html, /done · 1 error/);
    assert.doesNotMatch(html.split('data-testid="tool-group-status"')[0]!, /text-red-600/);
    assert.equal((html.match(/data-testid="tool-row"/g) ?? []).length, 3);
  });
});

describe("thread cards", () => {
  const card = { title: "Pick", fields: [{ id: "f", kind: "free-text", label: "Why" }] } as never;

  it("reads card calls from the record and a pending card that fell out of history", () => {
    const detail = {
      messages: [{ id: "m", role: "assistant", text: "", at, tools: [{ callId: "c1", name: "ask", args: {}, card, answer: { f: { value: "because" } } }] }],
      pendingCards: [{ callId: "c2", card }],
    } as never;
    const cards = cardsOfThread(detail);
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["c2"],
    );
    assert.deepEqual(cards.calls.c1!.answer, { f: { value: "because" } });
    assert.ok(cards.calls.c2);
  });

  it("drops a card from pending when it settles, marking a dismissal", () => {
    const base = cardsOfThread({ messages: [], pendingCards: [{ callId: "c2", card }] } as never);
    const settled = foldCardEvent(base, { type: "card-settled", callId: "c2", outcome: "dismissed", closed: "skipped" });
    assert.deepEqual(settled.pending, []);
    assert.equal(settled.calls.c2!.closed, "skipped");
  });

  it("keeps the pages a paged card had answered when a message supersedes it", () => {
    const base = cardsOfThread({ messages: [], pendingCards: [{ callId: "c2", card }] } as never);
    const settled = foldCardEvent(base, {
      type: "card-settled",
      callId: "c2",
      outcome: "dismissed",
      closed: "superseded",
      pageAnswers: { f: { value: "because" } },
      pagesDone: 1,
    });
    assert.equal(settled.calls.c2!.closed, "superseded");
    assert.deepEqual(settled.calls.c2!.pageAnswers, { f: { value: "because" } });
    assert.equal(settled.calls.c2!.pagesDone, 1);
  });
});

describe("a settled ask in a run of tool calls", () => {
  const messages = [
    {
      id: "entry-3",
      role: "assistant",
      text: "",
      at,
      tools: [
        { callId: "b1", name: "bash", args: { command: "ls" }, result: "ok", isError: false },
        { callId: "a1", name: "ask", args: {}, result: "x", isError: false },
        { callId: "a2", name: "ask", args: {}, result: "y", isError: false },
        { callId: "t1", name: "task_done", args: {}, result: "done", isError: false },
        { callId: "b2", name: "bash", args: { command: "pwd" }, result: "ok", isError: false },
      ],
    },
  ] as never;
  const parts = projectMessages({ ...emptyThreadView, messages, live: null })[0]!.parts;

  it("stands alone between two groups instead of folding into one (answered, skipped or replaced asks)", () => {
    const items = renderItems(parts, false, new Set(["a1", "a2"]));
    assert.deepEqual(
      items.map((i) => i.kind),
      ["tool", "tool", "tool", "group"],
    );
    assert.deepEqual(
      items.map((i) => (i.kind === "tool" ? i.entry.callId : "g")),
      ["b1", "a1", "a2", "g"],
    );
    const group = items[3]!;
    assert.deepEqual(group.kind === "group" && group.entries.map((e) => e.name), ["task_done", "bash"]);
  });

  it("still folds an ask that has no record (still open)", () => {
    const items = renderItems(parts, false);
    assert.deepEqual(
      items.map((i) => i.kind),
      ["group"],
    );
  });
});

describe("live status row", () => {
  const live = (over: object) => ({ turnId: "t1", text: "", thinking: "", tools: [], ...over });

  it("keeps a Writing bash… row after thinking ends and after a finished tool", () => {
    const labelOf = (l: object) => {
      const m = projectMessages({ messages: [], live: live(l) as never }).at(-1)!;
      const last = renderItems(m.parts, true).at(-1)!;
      return last.kind === "reasoning" ? last.part.label : undefined;
    };
    // thinking text is in, then the model starts writing a call
    assert.equal(labelOf({ thinking: "hm", writing: "bash" }), "Writing bash…");
    // a tool just finished and the next call is being written: the last part is a settled tool row
    const done = { callId: "c0", name: "read", args: {}, result: "ok", ended: true, textOffset: 0 };
    assert.equal(labelOf({ thinking: "hm", tools: [done], writing: "bash" }), "Writing bash…");
  });
});

/** Synthetic edge cases the recordings don't cover. Shapes follow the captured engine events. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventMapper, type EngineEvent, type EngineSnapshot } from "./events.js";

const ev = (e: unknown) => e as EngineEvent;
const start = (id = 1) => ev({ type: "run_start", inputs: [id] });
const end = (id = 1) => ev({ type: "run_end", inputs: [id] });
const sub = (id: number, status: string, reason?: string) => ev({ type: "submission", record: { type: "input", id, conversationId: 1, status, reason } });
const asstStart = (content: unknown[]) => ev({ type: "message_start", message: { role: "assistant", content } });
const delta = (d: string, kind = "text_delta") => ev({ type: "message_update", changes: [{ type: kind, contentIndex: 0, delta: d }] });
const asstEnd = (content: unknown[], extra: object = {}) =>
  ev({ type: "message_end", entry: { kind: "pi.assistant", id: 5, conversationId: 1, model: [{ role: "assistant", content, stopReason: "stop", ...extra }] } });

const map = (...events: EngineEvent[]) => {
  const m = createEventMapper();
  return [...m.push(events), ...m.flush()];
};

describe("text reconciliation", () => {
  it("emits nothing from message_start when it carries no text", () => {
    const out = map(start(), asstStart([]), delta("hi"), asstEnd([{ type: "text", text: "hi" }]), end(), sub(1, "done"));
    expect(out.filter((e) => e.type === "text-delta")).toHaveLength(1);
  });

  it("emits only the unstreamed tail at message_end", () => {
    const out = map(
      start(),
      asstStart([{ type: "text", text: "Hel" }]),
      delta("lo, wo"),
      asstEnd([{ type: "text", text: "Hello, world" }]),
      end(),
      sub(1, "done"),
    );
    expect(out.filter((e) => e.type === "text-delta").map((e: any) => e.text)).toEqual(["Hel", "lo, wo", "rld"]);
  });

  it("does not repeat text when the stream already complete", () => {
    const out = map(start(), asstStart([]), delta("abc"), asstEnd([{ type: "text", text: "abc" }]), end(), sub(1, "done"));
    expect(out.filter((e) => e.type === "text-delta")).toHaveLength(1);
  });

  it("resets per assistant message (second round starts fresh)", () => {
    const out = map(
      start(),
      asstStart([{ type: "text", text: "one" }]),
      asstEnd([{ type: "text", text: "one" }]),
      asstStart([{ type: "text", text: "two" }]),
      asstEnd([{ type: "text", text: "two" }]),
      end(),
      sub(1, "done"),
    );
    expect(out.filter((e) => e.type === "text-delta").map((e: any) => e.text)).toEqual(["one", "two"]);
  });

  it("maps thinking deltas and reconciles thinking tail", () => {
    const out = map(
      start(),
      asstStart([{ type: "thinking", thinking: "hm" }]),
      delta("m, ", "thinking_delta"),
      asstEnd([
        { type: "thinking", thinking: "hmm, ok" },
        { type: "text", text: "x" },
      ]),
      end(),
      sub(1, "done"),
    );
    expect(out.filter((e) => e.type === "thinking-delta").map((e: any) => e.text)).toEqual(["hm", "m, ", "ok"]);
  });

  it("a diverged final yields a corrective resync, no trailing delta", () => {
    const out = map(start(), asstStart([]), delta("abandoned partial"), asstEnd([{ type: "text", text: "fresh answer" }]), end(), sub(1, "done"));
    expect(out.map((e) => e.type)).toEqual(["turn-start", "text-delta", "resync", "turn-end"]);
    expect(out[2]).toEqual({
      type: "resync",
      correction: { turnId: "turn-1", text: "fresh answer", thinking: "", staleText: "abandoned partial", staleThinking: "" },
    });
  });

  it("a final that is a strict prefix of the streamed text also corrects", () => {
    const out = map(start(), asstStart([]), delta("abcdef"), asstEnd([{ type: "text", text: "abc" }]), end(), sub(1, "done"));
    expect(out.filter((e) => e.type === "resync")).toHaveLength(1);
    expect(out.filter((e) => e.type === "text-delta")).toHaveLength(1);
  });

  it("a diverged thinking block corrects too; the next message starts clean", () => {
    const out = map(
      start(),
      asstStart([]),
      delta("old thought", "thinking_delta"),
      delta("same", "text_delta"),
      asstEnd([
        { type: "thinking", thinking: "new thought" },
        { type: "text", text: "same" },
      ]),
      asstStart([{ type: "text", text: "next" }]),
      asstEnd([{ type: "text", text: "next" }]),
      end(),
      sub(1, "done"),
    );
    const r = out.filter((e) => e.type === "resync") as any[];
    expect(r).toHaveLength(1);
    expect(r[0].correction).toMatchObject({ thinking: "new thought", staleThinking: "old thought", text: "same", staleText: "same" });
  });

  it("matching or extending finals never resync", () => {
    const out = map(start(), asstStart([]), delta("abc"), asstEnd([{ type: "text", text: "abcd" }]), end(), sub(1, "done"));
    expect(out.some((e) => e.type === "resync")).toBe(false);
  });

  it("ignores user/system/tool-result messages", () => {
    const out = map(
      start(),
      ev({ type: "message_start", message: { role: "user", content: "hi" } }),
      ev({ type: "message_start", message: { role: "toolResult", content: [{ type: "text", text: "x" }] } }),
      end(),
      sub(1, "done"),
    );
    expect(out.map((e) => e.type)).toEqual(["turn-start", "turn-end"]);
  });
});

describe("turn-end reason", () => {
  it("waits for the submission; reason from its status", () => {
    const m = createEventMapper();
    expect(m.push([start(), end()]).map((e) => e.type)).toEqual(["turn-start"]);
    expect(m.push([sub(1, "unanswered", "aborted")])).toEqual([{ type: "turn-end", turnId: "turn-1", reason: "aborted" }]);
  });
  it("unanswered for another reason is an error", () => {
    expect(map(start(), end(), sub(1, "unanswered", "boom")).at(-1)).toMatchObject({ reason: "error" });
  });
  it("a steered input's submission after the turn closed is ignored", () => {
    const out = map(start(1), ev({ type: "run_end", inputs: [1, 2] }), sub(1, "done"), sub(2, "done"));
    expect(out.filter((e) => e.type === "turn-end")).toHaveLength(1);
  });
  it("falls back to the message stopReason when the stream ends before the submission", () => {
    const out = map(start(), asstStart([]), asstEnd([{ type: "text", text: "p" }], { stopReason: "aborted" }), end());
    expect(out.at(-1)).toMatchObject({ type: "turn-end", reason: "aborted" });
  });
  it("model error emits an error event, then turn-end error", () => {
    const out = map(start(), asstStart([]), asstEnd([], { stopReason: "error", errorMessage: "overloaded" }), end(), sub(1, "done"));
    expect(out.map((e) => e.type)).toEqual(["turn-start", "error", "turn-end"]);
    expect(out[1]).toMatchObject({ message: "overloaded" });
  });
  describe("a turn with no anthropic key (work-wolfpack-71LeXut)", () => {
    const noKeyError = (errorMessage: string) => map(start(), asstStart([]), asstEnd([], { stopReason: "error", errorMessage }), end(), sub(1, "done"))[1];
    const app = "No API key yet. Add one in Pack → Keys, then send again.";
    const plain = "No Anthropic API key is set for this wolf. Add one in Pack → Keys, then send again.";
    afterEach(() => vi.unstubAllEnvs());

    it("in the desktop app (WOLFPACK_SINGLE_MAC=1) points to Pack → Keys, for both pi-ai phrasings and a wrapped message", () => {
      vi.stubEnv("WOLFPACK_SINGLE_MAC", "1");
      expect(noKeyError("Provider is not configured: anthropic")).toMatchObject({ type: "error", message: app });
      expect(noKeyError("No API key for provider: anthropic")).toMatchObject({ message: app });
      expect(noKeyError("Error: 401 - No API key for provider: anthropic. Use /login")).toMatchObject({ message: app });
    });

    it("without the flag gives the plain no-key message, with no app-only path", () => {
      vi.stubEnv("WOLFPACK_SINGLE_MAC", "");
      expect(noKeyError("Provider is not configured: anthropic")).toMatchObject({ message: plain });
    });
  });
});

describe("tools", () => {
  const tstart = (id: string, extra = {}) => ev({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { c: 1 }, ...extra });
  const tupd = (id: string, output: unknown, extra = {}) => ev({ type: "tool_execution_update", toolCallId: id, toolName: "bash", output, ...extra });
  const tend = (id: string, entry?: unknown, extra = {}) => ev({ type: "tool_execution_end", toolCallId: id, toolName: "bash", entry, ...extra });

  it("applies trimStart + append to the accumulated output", () => {
    const out = map(start(), tstart("c"), tupd("c", { set: "abcdef" }), tupd("c", { trimStart: 3, append: "XY" }));
    expect(out.filter((e) => e.type === "tool-update").map((e: any) => e.output)).toEqual(["abcdef", "defXY"]);
  });
  const outputs = (out: ReturnType<typeof map>, callId = "c") => out.flatMap((e) => (e.type === "tool-update" && e.callId === callId ? [e.output] : []));

  it("sends only the end of a long running output, while a call cut off midway still ends with all of it", () => {
    const long = `${"a".repeat(100_000)}the end`;
    const out = map(start(), tstart("c"), tupd("c", { set: long }), tupd("c", { append: "!" }), tend("c"));
    for (const o of outputs(out)) expect(o.length).toBeLessThanOrEqual(513);
    expect(outputs(out).at(-1)).toMatch(/^….*the end!$/);
    expect(out.at(-1)).toMatchObject({ type: "tool-end", result: `${long}!`, isError: true });
  });
  it("changes a long output's tail length when the output changes, so the console still sees it arrive", () => {
    const row = `${"x".repeat(99)}\n`;
    const out = map(start(), tstart("c"), tupd("c", { set: row.repeat(20) }), ...Array.from({ length: 5 }, () => tupd("c", { append: row })));
    const lengths = outputs(out).map((o) => JSON.stringify(o).length);
    for (let i = 1; i < lengths.length; i++) expect(lengths[i]).not.toBe(lengths[i - 1]);
  });
  it("changes the tail's length when a command's output window slides onto identical text", () => {
    const repeat = tupd("c", { trimStart: 2, append: "y\n" });
    const out = map(start(), tstart("c"), tupd("c", { set: "y\n".repeat(1000) }), repeat, repeat, repeat);
    const lengths = outputs(out).map((o) => o.length);
    expect(lengths).toHaveLength(4);
    for (let i = 1; i < lengths.length; i++) expect(lengths[i]).not.toBe(lengths[i - 1]);
  });
  it("cuts the first tail after an engine snapshot afresh", () => {
    const out = map(
      start(),
      tstart("c"),
      tupd("c", { set: "a".repeat(2000) }),
      ev({ type: "snapshot", entries: [], run: { inputs: [1] }, tools: [{ callId: "c", status: "running", output: "b".repeat(2000) }] }),
      tupd("c", { append: "b" }),
    );
    expect(outputs(out).at(-1)).toBe(`…${"b".repeat(512)}`);
  });
  it("tails each of several running calls from its own output after set and trimStart, without splitting a character", () => {
    const out = map(
      start(),
      tstart("a"),
      tstart("b"),
      tupd("a", { set: `${"🐺".repeat(1000)}x` }),
      tupd("b", { set: "b".repeat(2000) }),
      tupd("a", { trimStart: 1990, append: "end of a" }),
      tupd("b", { set: "replaced" }),
    );
    expect(outputs(out, "a")[0]).toBe(`…${"🐺".repeat(255)}x`);
    expect(outputs(out, "a")[1]).toBe("🐺🐺🐺🐺🐺xend of a");
    expect(outputs(out, "b")[1]).toBe("replaced");
  });

  it("a faulted tool (no result entry) ends as an error with its partial output", () => {
    const out = map(start(), tstart("c"), tupd("c", { set: "half" }), tend("c"));
    expect(out.at(-1)).toMatchObject({ type: "tool-end", callId: "c", result: "half", isError: true });
  });
  it("surfaces isError from the result entry", () => {
    const entry = { kind: "pi.tool-result", model: [{ role: "toolResult", isError: true, content: [{ type: "text", text: "nope" }] }] };
    expect(map(start(), tstart("c"), tend("c", entry)).at(-1)).toMatchObject({ result: "nope", isError: true });
  });
  it("does not surface nested tool calls", () => {
    const out = map(
      start(),
      tstart("p/1", { parentToolCallId: "p" }),
      tupd("p/1", { set: "x" }, { parentToolCallId: "p" }),
      tend("p/1", undefined, { parentToolCallId: "p" }),
    );
    expect(out.map((e) => e.type)).toEqual(["turn-start"]);
  });
});

describe("snapshots", () => {
  const snap = (extra: object = {}): EngineSnapshot =>
    ({
      type: "snapshot",
      entries: [],
      tools: [],
      nestedTools: [],
      compactions: [],
      inbox: [],
      agent: {},
      usage: { models: {}, tools: {} },
      ...extra,
    }) as EngineSnapshot;

  it("a mid-stream engine snapshot becomes a resync and reseeds turn state", () => {
    const m = createEventMapper();
    const out = m.push([
      ev(snap({ run: { inputs: [9] }, generation: { attempt: 1, message: { role: "assistant", content: [{ type: "text", text: "so far" }] } } })),
      delta(" more"),
      asstEnd([{ type: "text", text: "so far more!" }]),
    ]);
    expect(out.map((e) => e.type)).toEqual(["resync", "text-delta", "text-delta"]);
    expect(out.slice(1).map((e: any) => [e.turnId, e.text])).toEqual([
      ["turn-9", " more"],
      ["turn-9", "!"],
    ]);
  });

  it("seeding from an attach snapshot joins a run in progress without a turn-start", () => {
    const m = createEventMapper(snap({ run: { inputs: [3] }, tools: [{ callId: "c", name: "bash", status: "running", output: "ab" }] }));
    const out = m.push([tupd("c"), end(3), sub(3, "done")]);
    expect(out.map((e) => e.type)).toEqual(["tool-update", "turn-end"]);
    expect(out[0]).toMatchObject({ output: "abcd", turnId: "turn-3" });
    function tupd(id: string) {
      return ev({ type: "tool_execution_update", toolCallId: id, toolName: "bash", output: { append: "cd" } });
    }
  });

  it("events with no known turn are dropped", () => {
    expect(map(delta("orphan"))).toEqual([]);
  });
});

describe("restreamed blocks (text_start / block / message)", () => {
  const upd = (...changes: object[]) => ev({ type: "message_update", changes });
  const textOf = (out: any[]) =>
    out
      .filter((e) => e.type === "text-delta")
      .map((e) => e.text)
      .join("");

  it("text_start head + delta + block replace + final: nothing is lost, no resync", () => {
    const out = map(
      start(),
      asstStart([]),
      upd({ type: "text_start", contentIndex: 0, block: { type: "text", text: "HEAD-" } }),
      upd({ type: "text_delta", contentIndex: 0, delta: "MIDDLE-" }),
      upd({ type: "block", contentIndex: 0, block: { type: "text", text: "HEAD-MIDDLE-MORE-" } }),
      asstEnd([{ type: "text", text: "HEAD-MIDDLE-MORE-TAIL" }]),
      end(),
      sub(1, "done"),
    );
    expect(out.some((e) => e.type === "resync")).toBe(false);
    expect(textOf(out)).toBe("HEAD-MIDDLE-MORE-TAIL");
  });

  it("a block replace that does not extend what streamed yields a correction carrying the block text", () => {
    const out = map(
      start(),
      asstStart([]),
      upd({ type: "text_delta", contentIndex: 0, delta: "old" }),
      upd({ type: "block", contentIndex: 0, block: { type: "text", text: "new text" } }),
      asstEnd([{ type: "text", text: "new text!" }]),
      end(),
      sub(1, "done"),
    );
    const r = out.filter((e) => e.type === "resync") as any[];
    expect(r).toHaveLength(1);
    expect(r[0].correction).toMatchObject({ text: "new text", staleText: "old" });
    expect(textOf(out.slice(out.indexOf(r[0]) + 1))).toBe("!");
  });

  it("a whole `message` change reseeds from its blocks", () => {
    const out = map(
      start(),
      asstStart([]),
      upd({
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hm" },
            { type: "text", text: "HEAD-" },
          ],
        },
      }),
      upd({ type: "text_delta", contentIndex: 1, delta: "x" }),
      asstEnd([
        { type: "thinking", thinking: "hm" },
        { type: "text", text: "HEAD-x-TAIL" },
      ]),
      end(),
      sub(1, "done"),
    );
    expect(out.some((e) => e.type === "resync")).toBe(false);
    expect(textOf(out)).toBe("HEAD-x-TAIL");
    expect(
      out
        .filter((e) => e.type === "thinking-delta")
        .map((e: any) => e.text)
        .join(""),
    ).toBe("hm");
  });

  it("a thinking_start head is emitted", () => {
    const out = map(
      start(),
      asstStart([]),
      upd({ type: "thinking_start", contentIndex: 0, block: { type: "thinking", thinking: "head " } }),
      upd({ type: "thinking_delta", contentIndex: 0, delta: "rest" }),
      asstEnd([{ type: "thinking", thinking: "head rest" }]),
      end(),
      sub(1, "done"),
    );
    expect(
      out
        .filter((e) => e.type === "thinking-delta")
        .map((e: any) => e.text)
        .join(""),
    ).toBe("head rest");
  });
});

describe("object-upsert (show_decision)", () => {
  const dec = (chosen = "a", objectId = "d1") => ({
    objectId,
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    chosen,
    rationale: "r",
  });
  const call = (id: string, args: unknown) => ({ type: "toolCall", id, name: "show_decision", arguments: args });
  const toolStart = (id: string, args: unknown) => ev({ type: "tool_execution_start", toolCallId: id, toolName: "show_decision", args });
  const toolEnd = (id: string, isError = false) =>
    ev({
      type: "tool_execution_end",
      toolCallId: id,
      toolName: "show_decision",
      entry: {
        kind: "pi.tool_result",
        id: 9,
        conversationId: 1,
        model: [{ role: "toolResult", toolCallId: id, content: [{ type: "text", text: "ok" }], isError }],
      },
    });
  const snap = (entries: unknown[], extra: object = {}) =>
    ({
      type: "snapshot",
      entries,
      tools: [],
      nestedTools: [],
      compactions: [],
      inbox: [],
      agent: {},
      usage: { models: {}, tools: {} },
      ...extra,
    }) as unknown as EngineSnapshot;
  const asstEntry = (calls: unknown[]) => ({
    kind: "pi.assistant",
    id: 3,
    conversationId: 1,
    model: [{ role: "assistant", content: calls, stopReason: "toolUse" }],
  });
  const resultEntry = (id: string, isError = false) => ({
    kind: "pi.tool_result",
    id: 4,
    conversationId: 1,
    model: [{ role: "toolResult", toolCallId: id, content: [], isError }],
  });
  const upserts = (out: Array<{ type: string }>) =>
    out.filter((e) => e.type === "object-upsert") as unknown as Array<{ rev: number; objectId: string; textOffset?: number }>;

  it("upserts just before tool-end, with the merged text length as textOffset", () => {
    const out = map(
      start(),
      asstStart([]),
      asstEnd([{ type: "text", text: "Weighing" }]),
      toolStart("c1", dec()),
      toolEnd("c1"),
      asstStart([]),
      asstEnd([{ type: "text", text: "More" }]),
      toolStart("c2", dec("b")),
      toolEnd("c2"),
      end(),
      sub(1, "done"),
    );
    expect(out.map((e) => e.type).filter((t) => t === "object-upsert" || t === "tool-end")).toEqual(["object-upsert", "tool-end", "object-upsert", "tool-end"]);
    expect(upserts(out).map((u) => [u.rev, u.textOffset])).toEqual([
      [1, 8],
      [2, 8 + 2 + 4],
    ]);
  });

  it("failed calls and invalid args (unknown chosen) yield nothing and do not count", () => {
    const out = map(
      start(),
      toolStart("c1", dec()),
      toolEnd("c1", true),
      toolStart("c2", dec("zzz")),
      toolEnd("c2"),
      toolStart("c3", dec()),
      toolEnd("c3"),
      end(),
      sub(1, "done"),
    );
    expect(upserts(out).map((u) => u.rev)).toEqual([1]);
  });

  it("seedObjects: a snapshot with one completed call makes the next upsert rev 2 (no textOffset for a mid-turn joiner)", () => {
    const m = createEventMapper(snap([asstEntry([call("c0", dec())]), resultEntry("c0")], { run: { inputs: [1] } }));
    const out = m.push([toolStart("c1", dec("b")), toolEnd("c1")]);
    expect(upserts(out)).toEqual([expect.objectContaining({ rev: 2 })]);
    expect(upserts(out)[0]!.textOffset).toBeUndefined();
  });

  it("seedObjects: an errored earlier call does not count; an in-flight call (no result yet) upserts at its end as the next rev", () => {
    const m = createEventMapper(snap([asstEntry([call("c0", dec()), call("c1", dec("b"))]), resultEntry("c0", true)], { run: { inputs: [1] } }));
    // c1 has no result entry: still in flight; it completes now.
    expect(upserts(m.push([toolEnd("c1")])).map((u) => u.rev)).toEqual([1]);
  });

  it("seedObjects: a mid-turn joiner's next pin continues the pinRev counted in the snapshot", () => {
    const pinCall = (id: string, pinned: boolean) => ({ type: "toolCall", id, name: "pin", arguments: { objectId: "d1", pinned } });
    const m = createEventMapper(
      snap([asstEntry([call("c0", { ...dec(), pinned: true }), pinCall("p0", false)]), resultEntry("c0"), resultEntry("p0")], { run: { inputs: [1] } }),
    );
    const out = m.push([
      ev({ type: "tool_execution_start", toolCallId: "p1", toolName: "pin", args: { objectId: "d1", pinned: true } }),
      ev({
        type: "tool_execution_end",
        toolCallId: "p1",
        toolName: "pin",
        entry: {
          kind: "pi.tool_result",
          id: 9,
          conversationId: 1,
          model: [{ role: "toolResult", toolCallId: "p1", content: [{ type: "text", text: "ok" }], isError: false }],
        },
      }),
    ]);
    expect(out.filter((e) => e.type === "object-pin")).toEqual([expect.objectContaining({ objectId: "d1", pinned: true, pinRev: 3 })]);
  });

  it("a revision that omits `pinned` after `pinned: false` carries no pin state (the object stays unpinned)", () => {
    const out = map(start(), toolStart("c1", { ...dec(), pinned: false }), toolEnd("c1"), toolStart("c2", dec("b")), toolEnd("c2"), end(), sub(1, "done"));
    const ups = out.filter((e) => e.type === "object-upsert") as unknown as Array<{ pinned?: boolean; pinRev?: number }>;
    expect(ups.map((u) => [u.pinned, u.pinRev])).toEqual([
      [false, 1],
      [undefined, undefined],
    ]);
  });

  it("the resync path (mid-stream engine snapshot) re-seeds revs from the snapshot", () => {
    const m = createEventMapper();
    const first = m.push([start(), toolStart("c1", dec()), toolEnd("c1")]);
    expect(upserts(first).map((u) => u.rev)).toEqual([1]);
    const resync = m.push([snap([asstEntry([call("c1", dec())]), resultEntry("c1")], { run: { inputs: [1] } })]);
    expect(resync.map((e) => e.type)).toContain("resync");
    expect(upserts(m.push([toolStart("c2", dec("b")), toolEnd("c2")])).map((u) => u.rev)).toEqual([2]);
  });
});

describe("tool call writing", () => {
  it("emits one tool-writing with the tool name at toolcall_start and nothing for its deltas", () => {
    const upd = (...changes: object[]) => ev({ type: "message_update", changes });
    const out = map(
      start(),
      asstStart([]),
      upd({ type: "toolcall_start", contentIndex: 1, block: { type: "toolCall", id: "c1", name: "bash", arguments: {} } }),
      upd({ type: "toolcall_delta", contentIndex: 1, path: ["command"], delta: "ls" }),
      upd({ type: "toolcall_delta", contentIndex: 1, path: ["command"], delta: " -la" }),
      asstEnd([{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls -la" } }]),
      end(),
      sub(1, "done"),
    );
    const writing = out.filter((e) => e.type === "tool-writing");
    expect(writing).toHaveLength(1);
    expect(writing[0]).toMatchObject({ type: "tool-writing", callId: "c1", contentIndex: 1, name: "bash" });
  });
});

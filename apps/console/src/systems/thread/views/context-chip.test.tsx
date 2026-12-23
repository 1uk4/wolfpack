/** Seam: ContextChip and turnState (TH-02.3, TH-02.23-.29): fill bar, token label, one turn-state icon, amber past startAt, tooltip with the window and compactions. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

const { ContextChip } = await import("./context-chip.tsx");
const { turnState } = await import("../model/thread-context.ts");
afterEach(() => unmountView());

const ctx = (over: object = {}) =>
  ({ tokens: 38_000, window: 200_000, startAt: 150_000, compactions: { count: 2, lastAt: "2026-12-01T10:00:00.000Z" }, compacting: false, ...over }) as never;
const chip = async (context: unknown, state: "idle" | "working" | "waiting" = "idle") =>
  (
    await mountView(<ContextChip context={context as never} state={state} turnRunning={false} busy={false} error={null} onCompact={() => {}} />, {
      hash: "#/",
      api: {},
    })
  ).host;
const q = (h: Element, s: string) => h.querySelector(s) as HTMLElement | null;

describe("turnState", () => {
  it("is working from the server when this tab started no turn, and waiting on you wins", () => {
    assert.equal(turnState({ running: false, serverStatus: "busy", pendingCards: false }), "working");
    assert.equal(turnState({ running: true, serverStatus: "busy", pendingCards: true }), "waiting");
    assert.equal(turnState({ running: false, serverStatus: "needs-you", pendingCards: false }), "waiting");
    assert.equal(turnState({ running: true, pendingCards: false }), "working");
    assert.equal(turnState({ running: false, serverStatus: "idle", pendingCards: false }), "idle");
  });
});

describe("context-chip", () => {
  it("fills the bar to the percent of the window and shows the bare token count", async () => {
    const h = await chip(ctx());
    assert.equal(q(h, "[role=progressbar]")!.getAttribute("aria-valuenow"), "19");
    assert.equal(text(q(h, "[data-testid=context-chip]")!), "38k");
  });
  it("shows one icon whose label is the turn state", async () => {
    assert.equal(q(await chip(ctx(), "working"), "[data-testid=turn-state]")!.getAttribute("aria-label"), "Working");
    unmountView();
    assert.equal(q(await chip(ctx(), "waiting"), "[data-testid=turn-state]")!.getAttribute("aria-label"), "Waiting on you");
    unmountView();
    assert.equal(q(await chip(ctx(), "idle"), "[data-testid=turn-state]")!.getAttribute("aria-label"), "Idle");
  });
  it("turns amber past startAt and not at it", async () => {
    assert.equal(q(await chip(ctx({ tokens: 150_001 })), "[data-testid=context-chip]")!.getAttribute("data-warn"), "true");
    unmountView();
    assert.equal(q(await chip(ctx({ tokens: 150_000 })), "[data-testid=context-chip]")!.getAttribute("data-warn"), null);
  });
  it("puts the window and compactions in the tooltip, and summarising while compacting", async () => {
    const t = q(await chip(ctx()), "[data-testid=context-chip]")!.getAttribute("title")!;
    assert.match(t, /200k/);
    assert.match(t, /2 compactions/);
    assert.doesNotMatch(t, /summarising/);
    unmountView();
    assert.match(q(await chip(ctx({ compacting: true })), "[data-testid=context-chip]")!.getAttribute("title")!, /summarising…/);
  });
});

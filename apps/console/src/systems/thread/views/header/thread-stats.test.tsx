import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client/browser";
import { mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

const { ThreadStats } = await import("./thread-stats.tsx");

afterEach(unmountView);

const sums = (o: object) => ({
  calls: 9,
  input: 0,
  output: 38_000,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd: 0,
  notionalUsd: 0,
  otherUsd: 0,
  unpriced: 0,
  ...o,
});
const SPLIT = {
  total: sums({ apiUsd: 41 }),
  own: sums({ apiUsd: 16 }),
  helperCount: 94,
  byAgent: [{ agent: "worker", count: 39, sums: sums({ apiUsd: 25, input: 1_000_000, cacheRead: 2_000_000, cacheWrite: 500_000, output: 885_000 }) }],
  byTask: [
    { taskId: "t0", sums: sums({ apiUsd: 30 }) },
    { taskId: null, sums: sums({ apiUsd: 11 }) },
  ],
  today: "2027-01-01",
  byDay: [{ day: "2027-01-01", sums: sums({ apiUsd: 16 }) }],
  topHelpers: [],
  partial: false,
};
const COST = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, calls: 7, usd: 0.43, partial: false };
const CONTEXT = { tokens: 173_000, window: 1_000_000, startAt: 200_000, compactions: { count: 0 }, compacting: false };
const TASKS = {
  shipped: 3,
  total: 5,
  graph: { nodes: ["done", "done", "done", "doing", "todo"].map((status, i) => ({ id: `t${i}`, label: `Task ${i}`, status })), edges: [] },
};
const GIT = { branch: "feat/lamp", base: "wolf/alpha", ahead: 13, behind: 0, dirty: true, changed: 3, head: null };
const HELPERS = [
  { id: "c1", title: "rows-fixes", agent: "worker", step: "tests" },
  { id: "c2", title: "rows-review", agent: "reviewer" },
];

const api = (split: unknown, compact: { runs: number }) => ({
  threads: {
    cost: async () => COST,
    costSplit: async () => {
      if (split instanceof Error) throw split;
      return split;
    },
    git: async () => GIT,
  },
  wolves: {
    settingsView: async () => ({ etag: "e1", config: {}, editable: ["compaction.startAt"] }),
    updateSettings: async () => ({}),
  },
  compact,
});
const mount = async (
  kind: "home" | "feature" | "helper",
  split: unknown = SPLIT,
  tasks?: unknown,
  o: { context?: object; turnRunning?: boolean; onCompact?: () => Promise<unknown>; helpers?: object[] } = {},
) =>
  mountView(
    <ThreadStats
      threadId="alpha/t1"
      wolf="alpha"
      kind={kind}
      context={{ ...CONTEXT, minStartAt: 60_000, maxStartAt: 900_000, ...o.context } as never}
      tasks={(tasks ?? null) as never}
      helpers={(o.helpers ?? HELPERS) as never}
      turnRunning={o.turnRunning ?? false}
      onCompact={o.onCompact ?? (async () => {})}
    />,
    { hash: "#/", api: api(split, { runs: 0 }) },
  );
const stats = (host: Element) => host.querySelector("button[aria-expanded]") as HTMLButtonElement;
const panel = () => document.querySelector('[role="dialog"]');
const shown = () => text(panel()!).replace(/\s+/g, " ");
const within = (name: RegExp) => [...panel()!.querySelectorAll("button")].filter((b) => name.test(b.textContent ?? ""));
const run = (fn: () => void) =>
  act(async () => {
    fn();
    await tick();
  });
const pointer = (el: Element, type: "pointerover" | "pointerout") =>
  run(() => el.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), { pointerType: "mouse", relatedTarget: document.body })));
const escape = (el: Element) => run(() => el.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })));
const focusIn = (el: Element) => run(() => el.dispatchEvent(new window.Event("focusin", { bubbles: true })));
const focusOut = (el: Element, to: Element) =>
  run(() => el.dispatchEvent(Object.assign(new window.Event("focusout", { bubbles: true }), { relatedTarget: to })));
const leave = async (el: Element) => {
  await pointer(el, "pointerout");
  await run(() => {});
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });
};
const cells = (host: Element) => [...host.querySelectorAll("[data-cell]")].map((c) => `${c.getAttribute("data-cell")}: ${text(c).replace(/\s+/g, " ").trim()}`);

describe("ThreadStats", () => {
  it("home: total with helpers, today, tokens out, helpers and context", async () => {
    const m = await mount("home");
    assert.deepEqual(cells(m.host), [
      "cost: Cost$41.00",
      "today: Today$16.00",
      "tokens: Tokens out38k",
      "helpers: Helpers2 active / 94",
      "context: Context17% 173k / 1M",
    ]);
    assert.equal(m.host.querySelectorAll("button").length, 1);
    assert.ok(stats(m.host).querySelector("button, a, input") === null);
  });

  it("feature: tasks with one segment each instead of today", async () => {
    const m = await mount("feature", SPLIT, TASKS);
    assert.equal(cells(m.host)[1], "tasks: Tasks3 / 5");
    assert.equal(m.host.querySelectorAll("[data-cell=tasks] i").length, 5);
  });

  it("helper: its own cost, tokens and context, with no helper split", async () => {
    const m = await mount("helper", { ...SPLIT, own: sums({ apiUsd: 2, output: 5_000 }) });
    assert.deepEqual(cells(m.host), ["cost: Cost$2.00", "tokens: Tokens out5k", "context: Context17% 173k / 1M"]);
  });

  it("helper details: the compaction controls and plain figures, nothing else", async () => {
    const m = await mount("helper", { ...SPLIT, own: sums({ apiUsd: 2, input: 1200, output: 5_000, calls: 4 }) });
    await run(() => stats(m.host).click());
    assert.equal(within(/^Compact now$/).length, 1);
    assert.equal(within(/^Edit$/).length, 1);
    assert.match(shown(), /Tokens in\s*1\.2k.*Tokens out\s*5k.*Calls\s*4/);
    assert.doesNotMatch(shown(), /Cost of this thread|Most expensive|Active now|Branch|newer version/);
  });

  it("says helpers are missing when the split cannot be read", async () => {
    const m = await mount("home", new Error("boom"));
    assert.match(m.host.querySelector("[data-cell=cost]")!.getAttribute("title") ?? "", /helpers.*missing/i);
    await run(() => stats(m.host).click());
    assert.match(shown(), /helpers are missing/i);
  });

  it("closes when focus moves elsewhere, and Tab at the panel's end returns to the button", async () => {
    const m = await mount("home");
    const other = document.body.appendChild(document.createElement("button"));
    await focusIn(stats(m.host));
    const edit = within(/^Edit$/)[0]!;
    await focusOut(stats(m.host), edit);
    assert.ok(panel());
    await focusOut(edit, other);
    assert.ok(panel() === null, "panel closed");

    await focusIn(stats(m.host));
    const last = [...panel()!.querySelectorAll<HTMLElement>("button:not([disabled])")].at(-1)!;
    let returned = false;
    stats(m.host).focus = () => void (returned = true);
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => last });
    try {
      await run(() => last.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Tab" })));
    } finally {
      delete (document as { activeElement?: unknown }).activeElement;
    }
    assert.equal(returned, true);
    assert.ok(panel() === null, "panel closed");
    other.remove();
  });

  it("opens on focus again after a cancelled touch", async () => {
    const m = await mount("home");
    await run(() => stats(m.host).dispatchEvent(Object.assign(new window.Event("pointerdown", { bubbles: true }), { pointerType: "touch" })));
    await run(() => stats(m.host).dispatchEvent(Object.assign(new window.Event("pointercancel", { bubbles: true }), { pointerType: "touch" })));
    await focusIn(stats(m.host));
    assert.ok(panel());
  });

  it("closes a hover-opened panel once the size form is done and the pointer has already left", async () => {
    const m = await mount("home");
    await pointer(stats(m.host), "pointerover");
    await run(() => within(/^Edit$/)[0]!.click());
    await leave(panel()!);
    await escape(panel()!.querySelector("input")!);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    assert.ok(panel() === null, "panel closed");
  });

  it("a wolf without the split: the plain figure, and no today or helper total", async () => {
    const m = await mount("home", new V1ClientError("not_found", "no route"));
    assert.deepEqual(cells(m.host), ["cost: Cost$0.43", "tokens: Tokens out340", "helpers: Helpers2 active", "context: Context17% 173k / 1M"]);
  });

  it("home details: own against helpers, the helper table, feature threads apart from the total, and one set of compaction controls", async () => {
    const m = await mount("home", { ...SPLIT, own: sums({ apiUsd: 16 }), featureThreads: sums({ apiUsd: 25 }) });
    assert.ok(panel() === null, "panel closed");
    await run(() => stats(m.host).click());
    assert.equal(stats(m.host).getAttribute("aria-expanded"), "true");
    assert.equal(stats(m.host).getAttribute("aria-controls"), panel()!.id);
    assert.match(shown(), /\$41\.00/);
    assert.match(shown(), /Worker39\s*3\.5M\s*885k\s*\$25\.00/);
    assert.match(shown(), /Feature threads: \$25\.00, not part of the total/);
    assert.match(shown(), /rows-fixes.*tests/);
    assert.match(shown(), /Compacts at 200k/);
    assert.equal(within(/^Compact now$/).length, 1);
    assert.equal(within(/^Edit$/).length, 1);
  });

  it("feature details: cost per task by title, the rest between tasks, and the branch", async () => {
    const m = await mount("feature", SPLIT, TASKS);
    await run(() => stats(m.host).click());
    assert.match(shown(), /Task 0\s*\$30\.00/);
    assert.match(shown(), /Between tasks\s*\$11\.00/);
    assert.match(shown(), /3 files not committed.*13 ahead.*wolf\/alpha/);
    assert.doesNotMatch(shown(), /Pull request|Feature threads/);
  });

  it("details keep billing kinds apart and say not counted for what has no price", async () => {
    const m = await mount("home", {
      ...SPLIT,
      total: sums({ apiUsd: 4.1, notionalUsd: 12.3, unpriced: 82 }),
      byAgent: [{ agent: "scout", count: 11, sums: sums({ unpriced: 9 }) }],
      partial: true,
      since: "2026-12-20T10:00:00.000Z",
    });
    assert.equal(cells(m.host)[0], "cost: Cost$4.10 API + 1");
    await run(() => stats(m.host).click());
    assert.match(shown(), /\$4\.10 API\s*\$12\.30 plug-in · est\./);
    assert.match(shown(), /Scout.*not counted/);
    assert.match(shown(), /82 calls have no known price/);
    assert.match(shown(), /since 20 Dec/i);
    assert.doesNotMatch(shown(), /16\.40|\$0\.00/);
  });

  it("details of a wolf without the split: context, plain figures and why the split is missing", async () => {
    const m = await mount("home", new V1ClientError("not_found", "no route"));
    await run(() => stats(m.host).click());
    assert.match(shown(), /173k tokens · 17%/);
    assert.match(shown(), /Tokens in\s*1\.2k.*Tokens out\s*340.*Calls\s*7/);
    assert.match(shown(), /needs a newer version of alpha/);
  });

  it("opens on hover and closes when the pointer leaves, unless a click keeps it", async () => {
    const m = await mount("home");
    await pointer(stats(m.host), "pointerover");
    assert.ok(panel());
    await leave(stats(m.host));
    assert.ok(panel() === null, "panel closed");
    await pointer(stats(m.host), "pointerover");
    await run(() => stats(m.host).click());
    await leave(stats(m.host));
    assert.ok(panel());
    await escape(panel()!);
    assert.ok(panel() === null, "panel closed");
  });

  it("stays open while the size is edited; Escape there closes only the form", async () => {
    const m = await mount("home");
    await pointer(stats(m.host), "pointerover");
    await run(() => within(/^Edit$/)[0]!.click());
    await leave(panel()!);
    assert.ok(panel()?.querySelector("form"), "form still open");
    await escape(panel()!.querySelector("input")!);
    assert.ok(panel(), "panel still open");
    assert.ok(panel()!.querySelector("form") === null);
  });

  it("stays open while a compaction runs", async () => {
    let done = () => {};
    const m = await mount("home", SPLIT, undefined, { onCompact: () => new Promise<void>((r) => (done = r)) });
    await pointer(stats(m.host), "pointerover");
    await run(() => within(/^Compact now$/)[0]!.click());
    await leave(panel()!);
    assert.equal(within(/^Compacting…$/)[0]?.disabled, true);
    await run(done);
  });

  it("says why Compact is off while a turn runs", async () => {
    const m = await mount("home", SPLIT, undefined, { turnRunning: true });
    await run(() => stats(m.host).click());
    assert.equal(within(/^Compact now$/)[0]!.disabled, true);
    assert.match(shown(), /You can compact when alpha has finished this turn/);
  });

  it("active now: a row shows name, time and the step, and opens on press", async () => {
    const step = "bash cd /srv/a/very/long/path/that/never/ends && run the whole thing";
    const m = await mount("home", SPLIT, undefined, { helpers: [{ id: "c1", title: "rows-fixes", step, startedAt: new Date().toISOString() }] });
    await run(() => stats(m.host).click());
    const cut = panel()!.querySelector(`[title="${step}"]`)!;
    assert.equal(text(cut), step);
    assert.match(shown(), /rows-fixes.*\d+s/);
    const row = within(/rows-fixes/)[0]!;
    assert.equal(row.getAttribute("aria-expanded"), "false");
    await run(() => row.click());
    assert.equal(row.getAttribute("aria-expanded"), "true");
  });

  it("active now: names the first three running helpers and counts the rest", async () => {
    const helpers = ["one", "two", "three", "four", "five"].map((title) => ({ id: title, title }));
    const m = await mount("home", SPLIT, undefined, { helpers });
    await run(() => stats(m.host).click());
    assert.match(shown(), /one.*two.*three.*\+2 more/);
    assert.doesNotMatch(shown(), /four|five/);
    assert.ok(panel()!.querySelector('[title="four, five"]'));
  });

  it("feature details: only the 8 most expensive tasks, the rest counted and named", async () => {
    const costs = [9, 1, 8, 7, 2, 6, 5, 4, 3, 10];
    const byTask = costs.map((apiUsd, i) => ({ taskId: `t${i}`, sums: sums({ apiUsd }) }));
    const nodes = costs.map((_, i) => ({ id: `t${i}`, label: `Task ${i}`, status: "done" }));
    const m = await mount("feature", { ...SPLIT, byTask }, { shipped: 10, total: 10, graph: { nodes, edges: [] } });
    await run(() => stats(m.host).click());
    assert.match(shown(), /Task 0.*Task 2.*Task 9.*\+2 more/);
    assert.doesNotMatch(shown(), /Task 1|Task 4/);
    assert.ok(panel()!.querySelector('[title="Task 1, Task 4"]'));
  });
});

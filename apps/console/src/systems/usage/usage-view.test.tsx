/** Seam: the rendered Usage page on a fake SDK: a failed limits request stays in its own section. */
import { mountView, tick, unmountView } from "../../testing/mount-view";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";
import { UsageView } from "./views/usage-view";

const m = { calls: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 42, otherUsd: 0, unpriced: 0 };
const today = new Date().toISOString().slice(0, 10);
const KEYS: Record<string, string> = { day: today, wolf: "atlas", step: "chat", model: "model-a", project: "(none)" };

const api = (limits: () => Promise<unknown>, group = m) => ({
  wolves: { list: async () => ({ items: [] }) },
  usage: {
    stats: async ({ query }: { query: { by: string } }) => ({ by: query.by, groups: [{ key: KEYS[query.by], ...group }], total: group }),
    limits,
  },
});
const mount = async (limits: () => Promise<unknown>, client = api(limits)) => {
  document.documentElement.dataset.motion = "off";
  const view = await mountView(<UsageView />, { hash: "#/usage", api: client });
  await tick();
  return view.host;
};

describe("usage page", () => {
  afterEach(async () => {
    await unmountView();
    mock.timers.reset();
  });

  it("shows Not available when the limits request fails and keeps the rest of the page", async () => {
    const host = await mount(() => Promise.reject(new Error("down")));
    const limits = host.querySelector('[aria-label="Plan limits"]')!;
    assert.match(limits.textContent!, /Not available/);
    assert.match(host.textContent!, /atlas/);
    assert.match(host.textContent!, /\$42/);
    assert.match(host.textContent!, /No project/);
  });

  it("says a reset limit is waiting for a new reading, and reads again a minute later", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const entry = { key: "a", provider: "acme", providerLabel: "Acme", plan: null, status: "ok", readAt: "2030-01-06T23:00:00Z" };
    const limit = { id: "week", label: "Week", usedPercent: null as number | null, startsAt: null, resetsAt: null };
    let answer: object = { ...limit, justReset: true, resetAt: new Date().toISOString() };
    const host = await mount(async () => ({ entries: [{ ...entry, limits: [answer] }] }));
    const limits = () => host.querySelector('[aria-label="Plan limits"]')!.textContent!;
    assert.match(limits(), /Just reset/);
    assert.match(limits(), /Waiting for a new reading/);
    assert.doesNotMatch(limits(), /Not available/);
    answer = { ...limit, usedPercent: 3 };
    await act(async () => mock.timers.tick(60_000));
    await tick();
    assert.match(limits(), /3%/);
    assert.doesNotMatch(limits(), /Just reset/);
  });

  it("reads the limits again a minute after a reset that comes while the page is open", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2030-01-06T15:59:00Z") });
    const entry = { key: "a", provider: "acme", providerLabel: "Acme", plan: null, status: "ok", readAt: "2030-01-06T15:51:00Z" };
    const limit = { id: "week", label: "Week", usedPercent: 90, startsAt: null, resetsAt: "2030-01-06T16:00:00Z" as string | null };
    let answer = limit;
    const host = await mount(async () => ({ entries: [{ ...entry, limits: [answer] }] }));
    answer = { ...limit, usedPercent: 3, resetsAt: null };
    await act(async () => mock.timers.tick(2 * 60_000));
    await tick();
    assert.match(host.querySelector('[aria-label="Plan limits"]')!.textContent!, /3%/);
  });

  // Sunday 6 January 2030, a minute before 00:00 UTC.
  const sunday = Date.parse("2030-01-06T23:59:00Z");
  const range = (host: Element) => host.querySelector(".us-total .us-lab")!.textContent;
  const passed = (host: Element) => host.querySelector(".us-legend")!.textContent!;
  const week = {
    entries: [
      {
        key: "a",
        provider: "acme",
        providerLabel: "Acme",
        plan: null,
        status: "ok",
        readAt: "2030-01-06T23:00:00Z",
        limits: [{ id: "week", label: "Week", usedPercent: 40, startsAt: "2030-01-06T00:00:00Z", resetsAt: "2030-01-08T00:00:00Z" }],
      },
    ],
  };

  it("moves every section into the new day and week when the tab becomes visible again", async () => {
    mock.timers.enable({ apis: ["Date"], now: sunday });
    const host = await mount(async () => week);
    assert.equal(range(host), "31 Dec – 6 Jan");
    assert.match(passed(host), /Time 50%/);
    mock.timers.setTime(sunday + 12 * 3600_000);
    await act(async () => void document.dispatchEvent(new window.Event("visibilitychange")));
    await tick();
    assert.equal(range(host), "7 Jan");
    assert.match(passed(host), /Time 75%/);
  });

  it("reads the days again when the tab comes back on a new day", async () => {
    mock.timers.enable({ apis: ["Date"], now: sunday });
    const client = api(async () => week);
    const day = () => new Date().toISOString().slice(0, 10);
    client.usage.stats = async ({ query }) => {
      const key = query.by === "day" ? day() : KEYS[query.by];
      const usd = day() === "2030-01-07" ? 77 : 42;
      return { by: query.by, groups: [{ key, ...m, notionalUsd: usd }], total: m };
    };
    document.documentElement.dataset.motion = "off";
    const { host } = await mountView(<UsageView />, { hash: "#/usage", api: client });
    await tick();
    assert.equal(host.querySelector(".us-big")!.textContent, "$42");
    mock.timers.setTime(sunday + 12 * 3600_000);
    await act(async () => void document.dispatchEvent(new window.Event("visibilitychange")));
    await tick();
    assert.equal(host.querySelector(".us-big")!.textContent, "$77");
  });

  it("moves its clock on a refetch", async () => {
    mock.timers.enable({ apis: ["Date"], now: sunday });
    let fail = true;
    const host = await mount(async () => {
      if (fail) throw new Error("down");
      return week;
    });
    assert.equal(range(host), "31 Dec – 6 Jan");
    fail = false;
    mock.timers.setTime(sunday + 120_000);
    await act(async () => host.querySelector<HTMLButtonElement>(".us-retry")!.click());
    await tick();
    assert.equal(range(host), "7 Jan");
  });

  it("has no limits section when nothing is connected", async () => {
    const host = await mount(async () => ({ entries: [] }));
    assert.ok(host.querySelector('[aria-label="Plan limits"]') === null);
    assert.match(host.textContent!, /atlas/);
  });
});

describe("usage unit", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const use = (value: unknown) => Object.defineProperty(window, "localStorage", { value, configurable: true });
  const original = Object.getOwnPropertyDescriptor(window, "localStorage");
  afterEach(async () => {
    await unmountView();
    kept.clear();
    if (original) Object.defineProperty(window, "localStorage", original);
    else Reflect.deleteProperty(window, "localStorage");
  });

  const press = (host: Element, name: string) =>
    act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent === name)!.click());
  const spoken = (el: Element) => [el.textContent, ...[...el.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label"))].join(" ");
  const said = (host: Element) => {
    const page = host.querySelector(".us-grid-page")!.cloneNode(true) as Element;
    page.querySelector('[aria-label="Plan limits"]')?.remove();
    return spoken(page);
  };
  const limits = {
    entries: [
      {
        key: "a",
        provider: "acme",
        providerLabel: "Acme",
        plan: null,
        status: "ok",
        readAt: "2030-01-06T23:00:00Z",
        limits: [{ id: "week", label: "Week", usedPercent: 40, startsAt: null, resetsAt: null }],
      },
    ],
  };
  const big = (host: Element) => host.querySelector(".us-big")!.textContent;

  it("starts in cost, then shows tokens and no dollars in every period, and remembers it", async () => {
    use(storage);
    kept.set("wolfpack:usage-unit", "nonsense");
    const group = { ...m, input: 4_000_000, output: 3_000_000, notionalUsd: 4321 };
    const open = () =>
      mount(
        async () => limits,
        api(async () => limits, group),
      );
    let host = await open();
    assert.equal(big(host), "$4,321");
    await press(host, "Tokens");
    for (const [period, chart] of [
      ["Week", "section:has(.us-read)"],
      ["Month", "section:has(.us-cal)"],
      ["All time", "section:has(.us-read)"],
    ] as const) {
      await press(host, period);
      await tick();
      assert.doesNotMatch(said(host), /\$|est\.|Paid|unpriced|4\.3k|4,321/, period);
      assert.equal(big(host), "7.0M");
      const sections = [chart, '[aria-label="Wolves"]', '[aria-label="Threads"]', ".us-details"];
      if (period !== "All time") sections.push('[aria-label="Projects"]');
      for (const s of sections) assert.match(spoken(host.querySelector(s)!), /7\.0M/, `${period} ${s}`);
    }
    assert.match(host.querySelector('[aria-label="Plan limits"]')!.textContent!, /40%/);
    assert.match(said(host), /Input4\.0M.*Output3\.0M.*Cache read0.*Cache write0/);
    await unmountView();
    host = await open();
    assert.equal(big(host), "7.0M");
    await press(host, "Cost");
    assert.equal(big(host), "$4,321");
  });

  it("keeps each wolf's colour when tokens rank two same-coloured wolves the other way", async () => {
    use(storage);
    const client = api(async () => limits);
    client.wolves.list = async () => ({
      items: [
        { name: "dear", color: "yellow" },
        { name: "lean", color: "yellow" },
      ] as never[],
    });
    client.usage.stats = async ({ query }) => ({
      by: query.by,
      groups:
        query.by === "wolf"
          ? [
              { ...m, key: "dear", notionalUsd: 9 },
              { ...m, key: "lean", input: 500, notionalUsd: 1 },
            ]
          : [{ ...m, key: KEYS[query.by]! }],
      total: m,
    });
    const host = await mount(async () => limits, client);
    const swatches = () => [...host.querySelectorAll(".us-list li")].map((li) => [li.textContent!.slice(0, 4), li.querySelector("i")!.getAttribute("style")]);
    const [dear, lean] = swatches();
    assert.notEqual(dear![1], lean![1]);
    await press(host, "Tokens");
    assert.deepEqual(swatches(), [lean, dear]);
  });

  it("keeps the selected day when the unit changes, also when storage fails", async () => {
    const fail = () => {
      throw new Error("blocked");
    };
    use({ getItem: fail, setItem: fail });
    const host = await mount(async () => limits);
    await press(host, "Month");
    await tick();
    const day = () => host.querySelector('.us-cal button[aria-pressed="true"]')!.textContent;
    await act(async () => host.querySelector<HTMLButtonElement>(".us-cal button")!.click());
    await press(host, "Tokens");
    assert.equal(day(), "1");
    assert.equal(big(host), "2");
  });
});

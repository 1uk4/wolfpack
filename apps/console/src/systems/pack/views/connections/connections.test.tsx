import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair, unseal } from "@wolfpack/client/browser";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { act } from "react";

const { WolfPage } = await import("../wolves.tsx");

const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
});
beforeEach(() => stored.clear());
afterEach(unmountView);

const HOSTILE = '<img src=x onerror=alert(1)><a href="https://evil.example">click</a>';
const tool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `Does ${name}`,
  hints: { readOnly: true },
  hash: `sha256:${name.padEnd(20, "0")}`,
  schemaBytes: 10,
  mode: "off",
  status: "off",
  ...extra,
});

// One wolf key for every test: the form remembers the first fingerprint it sees.
const wolfKeys = generateMachineKeyPair();

async function setup(route: string, tools: unknown[] = [], service = "other", secondPage: unknown[] = [], omitted?: number, live: Live = {}) {
  const pair = await wolfKeys;
  const calls = {
    gets: 0,
    create: [] as { body: Record<string, string> }[],
    replace: [] as { body: Record<string, string> }[],
    rules: [] as { body: unknown }[],
  };
  const connection = {
    id: "cn-1",
    wolf: "alpha",
    service,
    name: "tools.example.com",
    url: "https://tools.example.com/mcp",
    keyHeader: "Authorization",
    state: "connected",
    keyPending: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const api = {
    connections: {
      replaceKey: async (a: { body: Record<string, string> }) => {
        calls.replace.push(a);
        return { connection };
      },
      list: async () => ({
        ...(await live.hold, {}),
        connections: [{ ...connection, ...live.connection }],
        wolfKey: { publicKey: pair.publicKey, fingerprint: "0".repeat(16), registeredAt: "2026-01-01T00:00:00.000Z" },
      }),
      get: async (a: { query: { cursor?: string } }) => {
        calls.gets++;
        const unlisted = live.listed === false;
        return {
          connection: { ...connection, ...live.connection },
          tools: unlisted ? [] : a.query.cursor ? secondPage : tools,
          total: unlisted ? 0 : tools.length + secondPage.length,
          next: secondPage.length && !a.query.cursor ? "2" : null,
          capturedAt: unlisted ? null : "2026-01-01T00:00:00.000Z",
          omitted,
        };
      },
      create: async (a: { body: Record<string, string> }) => {
        calls.create.push(a);
        return { connection };
      },
      setRules: async (a: { body: unknown }) => {
        calls.rules.push(a);
        return { ok: true };
      },
    },
  };
  const m = await mountView(<WolfPage name="alpha" embedded />, { hash: `#/settings?page=wolves&wolf=alpha&${route}`, api });
  return { ...m, calls, pair };
}

interface Live {
  listed?: boolean;
  hold?: Promise<void>;
  connection?: Record<string, unknown>;
}

const poll = () =>
  act(async () => {
    mock.timers.tick(3000);
    await tick();
  });

const click = async (el: Element | null | undefined) => {
  assert.ok(el, "element to click");
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick();
  });
};
const segment = (host: Element, name: string, label: string) =>
  [...host.querySelectorAll(`[role="group"][aria-label="${name}"] button`)].find((b) => b.textContent === label) as HTMLButtonElement;

describe("Connections screens", () => {
  it("sends only sealed text and leaves no key in the form", async () => {
    const f = await setup("connections=key&service=posthog");
    const input = f.host.querySelector('input[type="password"]') as HTMLInputElement;
    await type(input, "not-a-real-key-123");
    await click(button(f.host, /^Connect$/));
    assert.equal(f.calls.create.length, 1);
    const body = f.calls.create[0]!.body;
    assert.equal(JSON.stringify(f.calls.create[0]).includes("not-a-real-key-123"), false);
    assert.equal(body.url, "https://mcp.posthog.com/mcp?mode=tools");
    const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed!, {
      hostId: "alpha",
      cmdId: body.changeId!,
      slot: JSON.stringify([body.id, "https://mcp.posthog.com/mcp?mode=tools", "Authorization", null]),
    });
    assert.equal(opened.key, "not-a-real-key-123");
    assert.equal(input.value, "");
  });

  it("sends and seals the header name the owner typed, and refuses a reserved one", async () => {
    const f = await setup("connections=other");
    await type(f.host.querySelector('input[type="url"]') as HTMLInputElement, "https://tools.example.com/mcp");
    await click(button(f.host, /^With a key$/));
    await act(async () => void (window.dispatchEvent(new window.Event("hashchange")), await tick()));
    const header = f.host.querySelector("#service-key-header") as HTMLInputElement;
    assert.match(text(f.host), /Sent as Authorization: Bearer <key>\./);
    await type(f.host.querySelector('input[type="password"]') as HTMLInputElement, "not-a-real-key-123");
    await type(header, "Cookie");
    assert.equal((button(f.host, /^Connect$/) as HTMLButtonElement).disabled, true);
    await type(header, "X-API-Key");
    assert.match(text(f.host), /Sent as X-API-Key: <key>, with nothing added\./);
    await click(button(f.host, /^Connect$/));
    const body = f.calls.create[0]!.body;
    assert.equal(body.keyHeader, "X-API-Key");
    const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed!, {
      hostId: "alpha",
      cmdId: body.changeId!,
      slot: JSON.stringify([body.id, "https://tools.example.com/mcp", "X-API-Key", null]),
    });
    assert.equal(opened.key, "not-a-real-key-123");
  });

  it("stops saving a key when the wolf's key fingerprint changed, until it is accepted", async () => {
    stored.set("wolfpack:connection-key:alpha", "1111111111111111");
    const f = await setup("connections=key&service=posthog");
    assert.match(text(f.host), /key has changed/);
    assert.equal(f.host.querySelector('input[type="password"]'), null);
    await click(button(f.host, /^Trust the new key$/));
    await act(async () => void (await tick(500)));
    await click(button(f.host, /^Confirm: trust the new key$/));
    assert.notEqual(f.host.querySelector('input[type="password"]'), null);
  });

  it("ignores ?demo in production, so a changed fingerprint still stops saving a key", async () => {
    const env = process.env as Record<string, string | undefined>;
    const before = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      stored.set("wolfpack:connection-key:alpha", "1111111111111111");
      const f = await setup("connections=key&service=posthog&demo=1");
      assert.match(text(f.host), /key has changed/);
      assert.equal(Boolean(f.host.querySelector('input[type="password"]')), false);
      assert.equal(Boolean(f.host.querySelector('a[href*="demo="]')), false);
    } finally {
      env.NODE_ENV = before;
    }
  });

  const WARNING = /This service is on your own network\. This wolf will be able to send requests to it\./;
  const ORIGIN = "https://tools.example.com";
  const replaceKey = async (link: string, connection: Record<string, unknown> = {}) => {
    const f = await setup(`connections=cn-1&replace=${link}`, [], "other", [], undefined, { connection });
    const shown = text(f.host);
    await type(f.host.querySelector('input[type="password"]') as HTMLInputElement, "not-a-real-key-123");
    await click(button(f.host, /^Connect$/));
    assert.equal(f.calls.replace.length, 1);
    return { shown, body: f.calls.replace[0]!.body };
  };

  it("does not let a link approve private-network access to a connected service", async () => {
    const { shown, body } = await replaceKey("private");
    assert.doesNotMatch(shown, WARNING);
    assert.equal(body.privateOrigin, undefined);
  });

  it("warns on the key form before approving a service that failed as private", async () => {
    const failure = { reason: "private_network", at: "2026-01-01T00:00:00.000Z" };
    const { shown, body } = await replaceKey("private", { state: "key_failed", failure });
    assert.match(shown, WARNING);
    assert.ok(shown.includes(ORIGIN), shown);
    assert.equal(body.privateOrigin, ORIGIN);
  });

  it("keeps an approved private service's approval on a normal key replacement, and says so", async () => {
    const { shown, body } = await replaceKey("1", { privateOrigin: ORIGIN });
    assert.match(shown, WARNING);
    assert.equal(body.privateOrigin, ORIGIN);
  });

  it("says switched-on tools stay switched on when replacing a key, not that everything starts off", async () => {
    const hint = async (tools: unknown[]) => text((await setup("connections=cn-1&replace=1", [tool("list", {})], "other", tools)).host);
    const kept = await hint([tool("read", { mode: "allow", status: "allowed" })]);
    assert.match(kept, /Tools you already switched on stay switched on with the new key\./);
    assert.doesNotMatch(kept, /Everything starts off/);
    assert.match(await hint([tool("read", { mode: "ask", status: "ask" })]), /stay switched on with the new key/);
    assert.doesNotMatch(await hint([tool("read", {})]), /Everything starts off|stay switched on/);
  });

  it("offers no key form until the connection has loaded from the hub", async () => {
    let loaded = () => {};
    const hold = new Promise<void>((resolve) => (loaded = resolve));
    const f = await setup("connections=cn-1&replace=private", [], "other", [], undefined, { hold });
    assert.equal(Boolean(f.host.querySelector('input[type="password"]')), false);
    assert.equal(Boolean(button(f.host, /^Connect$/)), false);
    await act(async () => void (loaded(), await tick()));
    assert.equal(Boolean(f.host.querySelector('input[type="password"]')), true);
  });

  it("says the key is not protected", async () => {
    const f = await setup("connections=cn-1");
    assert.ok(text(f.host).includes("This wolf's shell can read this key. So can other wolves on this computer that run as the same user."), text(f.host));
    assert.match(text(f.host), /Not protected\./);
  });

  it("cannot allow a tool blocked for the pack", async () => {
    const f = await setup("connections=cn-1", [tool("drop_all", { status: "blocked" })]);
    assert.match(text(f.host), /Blocked for the pack/);
    assert.equal(segment(f.host, "drop_all", "Allow").disabled, true);
  });

  it('shows the tools, not "Everything is off", when a just-added service already has a tool allowed', async () => {
    const { host } = await setup("connections=cn-1&new=1", [tool("read", { mode: "allow", status: "allowed" })]);
    assert.doesNotMatch(text(host), /Everything is off/);
    assert.match(text(host), /Does read/);
  });

  it("keeps asking for a connected service's first tool list, and stops once it has arrived", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const live: Live = { listed: false };
      const f = await setup("connections=cn-1&new=1", [tool("read_notes")], "other", [], undefined, live);
      assert.match(text(f.host), /No tool list yet/);
      assert.doesNotMatch(text(f.host), /Everything is off/);
      live.listed = true;
      await poll();
      assert.match(text(f.host), /Everything is off/);
      const asked = f.calls.gets;
      await poll();
      assert.equal(f.calls.gets, asked);
    } finally {
      mock.timers.reset();
    }
  });

  it("stops asking for the tool list when the owner leaves the page", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const f = await setup("connections=cn-1", [], "other", [], undefined, { listed: false });
      const first = f.calls.gets;
      await poll();
      assert.ok(f.calls.gets > first, "polls while the page is open");
      await unmountView();
      const left = f.calls.gets;
      mock.timers.tick(9000);
      assert.equal(f.calls.gets, left);
    } finally {
      mock.timers.reset();
    }
  });

  it("says that the wolf could not delete the key while a disconnect is pending", async () => {
    const failure = { reason: "store_failed", at: "2026-01-01T00:00:00.000Z" };
    const f = await setup("connections=cn-1", [], "other", [], undefined, { connection: { state: "disconnecting", failure } });
    assert.match(text(f.host), /alpha could not delete its key file/);
    assert.doesNotMatch(text(f.host), /could not save/);
  });

  it("says how many tools were left out of the list", async () => {
    const f = await setup("connections=cn-1", [tool("read_notes")], "other", [], 12);
    assert.match(text(f.host), /12 tools were left out of this list/);
  });

  it("allows a changed tool only after its review and confirmation", async () => {
    const f = await setup("connections=cn-1", [tool("read_notes", { mode: "allow", status: "changed" })]);
    assert.match(text(f.host), /Changed, review/);
    assert.equal(segment(f.host, "read_notes", "Allow").disabled, true);
    assert.equal(segment(f.host, "read_notes", "Off").disabled, false);
    await click(button(f.host, /^Review and allow$/));
    assert.ok([...f.host.querySelectorAll('[role="alert"]')].some((a) => text(a).includes("read_notes") && text(a).includes("Does read_notes")));
    assert.equal(f.calls.rules.length, 0);
    await click(button(f.host, /^Confirm: allow read_notes$/));
    assert.deepEqual(f.calls.rules[0]!.body, { rules: [{ tool: "read_notes", mode: "allow", hash: "sha256:read_notes0000000000" }] });
  });

  it("shows a service's tool names and descriptions as plain text", async () => {
    const f = await setup("connections=cn-1", [tool(HOSTILE, { description: HOSTILE })]);
    assert.ok(text(f.host).includes(HOSTILE));
    assert.equal(f.host.querySelector("img"), null);
    assert.equal(f.host.querySelector('a[href*="evil.example"]'), null);
  });

  it("allows a PostHog row with a warning only after the warning is confirmed", async () => {
    const f = await setup("connections=cn-1", [tool("query-trends")], "posthog");
    const row = "Ask for charts and totals (can look up one person)";
    assert.match(text(f.host), /A wolf can narrow these to a single person, and results can include emails\./);
    await click(segment(f.host, row, "Allow"));
    assert.equal(f.calls.rules.length, 0);
    await click(button(f.host, /^Confirm: allow/));
    assert.deepEqual(f.calls.rules[0]!.body, { rules: [{ tool: "query-trends", mode: "allow", hash: "sha256:query-trends00000000" }] });
  });

  it("sends a PostHog row's changed tools only after their review, from any page of the tool list", async () => {
    const changed = tool("dashboard-templates-list", { mode: "allow", status: "changed" });
    const f = await setup("connections=cn-1", [tool("dashboards-get-all")], "posthog", [changed]);
    await click(segment(f.host, "Read dashboards", "Allow"));
    assert.deepEqual(f.calls.rules[0]!.body, {
      rules: [{ tool: "dashboards-get-all", mode: "allow", hash: "sha256:dashboards-get-all00" }],
    });
    await click(button(f.host, /^Review and allow/));
    assert.equal(f.calls.rules.length, 1);
    await click(button(f.host, /^Confirm: allow/));
    assert.deepEqual(f.calls.rules[1]!.body, {
      rules: [{ tool: "dashboard-templates-list", mode: "allow", hash: "sha256:dashboard-templates-list" }],
    });
  });

  it("closes a PostHog row's review when the tool changes again meanwhile", async () => {
    const name = "dashboard-templates-list";
    const listed = [tool(name, { mode: "allow", status: "changed" }), tool("insights-list")];
    const f = await setup("connections=cn-1", listed, "posthog");
    await click(button(f.host, /^Review and allow/));
    assert.ok([...f.host.querySelectorAll('[role="alert"]')].some((a) => text(a).includes(`Does ${name}`)));
    listed[0] = tool(name, { mode: "allow", status: "changed", hash: "sha256:changed-once-more-0000" });
    await click(segment(f.host, "Read insights", "Allow"));
    assert.equal(Boolean(button(f.host, /^Confirm: allow/)), false);
    assert.equal(f.calls.rules.length, 1);
  });

  it("says how many of a PostHog row's tools are available", async () => {
    const f = await setup("connections=cn-1", [tool("dashboards-get-all", { mode: "allow", status: "allowed" })], "posthog");
    assert.match(text(f.host), /1 of 2 available/);
  });

  it("saves Ask first with the tool's current hash", async () => {
    const f = await setup("connections=cn-1", [tool("send_note")]);
    await click(segment(f.host, "send_note", "Ask first"));
    assert.deepEqual(f.calls.rules[0]!.body, { rules: [{ tool: "send_note", mode: "ask", hash: "sha256:send_note00000000000" }] });
  });

  it("asks first for a changed tool only after its review and confirmation", async () => {
    const f = await setup("connections=cn-1", [tool("send_note", { mode: "ask", status: "changed" })]);
    assert.equal(segment(f.host, "send_note", "Ask first").disabled, true);
    await click(button(f.host, /^Review and ask first$/));
    assert.equal(f.calls.rules.length, 0);
    await click(button(f.host, /^Confirm: ask first for send_note$/));
    assert.deepEqual(f.calls.rules[0]!.body, { rules: [{ tool: "send_note", mode: "ask", hash: "sha256:send_note00000000000" }] });
  });

  it("asks first for every member of a PostHog row, after its warning", async () => {
    const f = await setup("connections=cn-1", [tool("query-trends"), tool("query-funnel")], "posthog");
    await click(segment(f.host, "Ask for charts and totals (can look up one person)", "Ask first"));
    assert.equal(f.calls.rules.length, 0);
    await click(button(f.host, /^Confirm: ask first for/));
    assert.deepEqual(f.calls.rules[0]!.body, {
      rules: [
        { tool: "query-trends", mode: "ask", hash: "sha256:query-trends00000000" },
        { tool: "query-funnel", mode: "ask", hash: "sha256:query-funnel00000000" },
        ...["retention", "lifecycle", "stickiness", "web-overview", "web-stats", "web-vitals"].map((n) => ({ tool: `query-${n}`, mode: "off" })),
      ],
    });
  });

  it("names the changed tool Ask first switches off, before saving and after", async () => {
    const tools = [tool("dashboards-get-all"), tool("dashboard-templates-list", { mode: "allow", status: "changed" })];
    const f = await setup("connections=cn-1", tools, "posthog");
    await click(segment(f.host, "Read dashboards", "Ask first"));
    assert.equal(f.calls.rules.length, 0);
    assert.match(text(f.host), /Will be switched off because it changed: dashboard-templates-list\./);
    await click(button(f.host, /^Confirm: ask first for Read dashboards$/));
    assert.equal(f.calls.rules.length, 1);
    assert.match(text(f.host), /Saved\. Ask first is on\. Switched off because it changed: dashboard-templates-list\./);
  });

  it("never shows a tool or a mixed row that asks first as allowed", async () => {
    const asks = { mode: "ask", status: "ask" };
    const f = await setup(
      "connections=cn-1",
      [tool("dashboards-get-all", { mode: "allow", status: "allowed" }), tool("dashboard-templates-list", asks), tool("insights-list", asks)],
      "posthog",
    );
    const pressed = (row: string) => ["Off", "Allow", "Ask first"].filter((l) => segment(f.host, row, l).getAttribute("aria-pressed") === "true");
    assert.deepEqual(pressed("Read insights"), ["Ask first"]);
    assert.deepEqual(pressed("Read dashboards"), []);
    assert.match(text(f.host), /Mixed/);
    assert.match(text(f.host), /1 allowed, 1 ask first\./);
    assert.match(text(f.host), /insights-list: Ask first/);
    assert.doesNotMatch(text(f.host), /Partly allowed|not built/);
  });

  it("offers asking first again first for a changed tool that asked first before", async () => {
    const f = await setup("connections=cn-1", [tool("send_note", { mode: "ask", status: "changed" })]);
    assert.match(text(f.host), /It was Ask first before\./);
    const review = [...f.host.querySelectorAll("button")].map((b) => b.textContent!).filter((t) => t.startsWith("Review"));
    assert.deepEqual(review, ["Review and ask first", "Review and allow"]);
  });
});

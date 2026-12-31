import { location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client/browser";

const { SectionTabs } = await import("./index.tsx");

afterEach(unmountView);

const SECRET = "wps_EXAMPLESECRET123";
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
    await tick();
  });
const btn = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "")) as HTMLButtonElement;
const row = (over: object) => ({ id: "k1", wolf: "scout", label: "Phone", createdAt: "2026-01-02T10:00:00.000Z", lastUsedAt: null, waiting: 0, ...over });

async function open(over: { rows?: ReturnType<typeof row>[]; fail?: Error; pathname?: string; origin?: string; wolves?: string[]; createFail?: Error } = {}) {
  Object.assign(location, { pathname: over.pathname ?? "/", origin: over.origin ?? "https://hub.example" });
  let rows = over.rows ?? [];
  const revoked: string[] = [];
  const api = {
    sendKeys: {
      list: async () => {
        if (over.fail) throw over.fail;
        return { items: rows, next: null };
      },
      create: async ({ body }: { body: { wolf: string; label: string } }) => {
        if (over.createFail) throw over.createFail;
        const made = row({ id: "new", ...body });
        rows = [...rows, made];
        return { ...made, key: SECRET };
      },
      revoke: async ({ path }: { path: { id: string } }) => {
        revoked.push(path.id);
        rows = rows.filter((r) => r.id !== path.id);
        return { ok: true as const };
      },
    },
    wolves: {
      list: async () => ({ items: (over.wolves ?? ["scout"]).map((name) => ({ name, machine: "laptop", state: "online", status: "active" })), next: null }),
    },
    machines: { list: async () => ({ machines: [], etag: "1", rev: 1 }) },
    localKeys: {
      list: async () => {
        throw new V1ClientError("not_found", "no route", undefined, undefined, 404);
      },
    },
  };
  const View = SectionTabs.sendKeys;
  const m = await mountView(<View />, { hash: "#/settings?page=connections", api });
  return { ...m, revoked };
}

const type = (input: Element, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")?.set?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick();
  });

const pick = (select: Element, value: string) =>
  act(async () => {
    Object.defineProperty(select, "value", { value, configurable: true });
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await tick();
  });

async function create(host: Element) {
  await type(host.querySelector("input")!, "Shortcut");
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  });
}

describe("Send keys", () => {
  it("shows a new key once, and it is gone after Done", async () => {
    const m = await open();
    assert.match(text(m.host), /No send keys yet/);
    await create(m.host);
    assert.match(text(m.host), new RegExp(`Bearer ${SECRET}`));
    assert.match(text(m.host), /will not be shown again/);
    assert.doesNotMatch(
      JSON.stringify([
        m.queryClient
          .getMutationCache()
          .getAll()
          .map((x) => x.state),
        m.queryClient
          .getQueryCache()
          .getAll()
          .map((x) => x.state),
      ]),
      /EXAMPLESECRET/,
    );
    await click(btn(m.host, /^Done$/));
    assert.doesNotMatch(m.host.innerHTML, /EXAMPLESECRET/);
    assert.match(text(m.host), /Shortcut/);
  });

  it("says when a key was never used, and counts waiting messages only above zero", async () => {
    const m = await open({ rows: [row({}), row({ id: "k2", label: "Watch", lastUsedAt: "2026-01-03T10:00:00.000Z", waiting: 2 })] });
    const [never, used] = [...m.host.querySelectorAll("li")].map((li) => li.textContent ?? "");
    assert.match(never!, /Never used/);
    assert.doesNotMatch(never!, /waiting/i);
    assert.match(used!, /Last used/);
    assert.match(used!, /2 messages waiting, kept up to 24 hours/);
  });

  it("switches a key off only after confirming, saying waiting messages are deleted", async () => {
    const m = await open({ rows: [row({ waiting: 1 })] });
    assert.match(text(m.host), /also deletes its waiting messages/);
    await click(btn(m.host, /^Switch off$/));
    assert.deepEqual(m.revoked, []);
    await act(async () => {
      await tick(600);
    });
    await click(btn(m.host, /^Confirm: switch off/));
    assert.deepEqual(m.revoked, ["k1"]);
    assert.match(text(m.host), /No send keys yet/);
  });

  it("shows why a key was not created, even after one was switched off", async () => {
    const m = await open({ rows: [row({})], createFail: new V1ClientError("invalid_request", "too many send keys", undefined, undefined, 400) });
    await click(btn(m.host, /^Switch off$/));
    await act(async () => {
      await tick(600);
    });
    await click(btn(m.host, /^Confirm: switch off/));
    await create(m.host);
    assert.match(m.host.querySelector("[role=alert]")?.textContent ?? "", /too many send keys/i);
  });

  it("tells a device that is not the owner's so, with no form", async () => {
    const m = await open({ fail: new V1ClientError("forbidden", "owner only", undefined, undefined, 403) });
    assert.match(text(m.host), /Only the owner can see send keys/);
    assert.ok(m.host.querySelector("form") === null);
  });

  it("shows a plain message on a hub without send keys", async () => {
    const m = await open({ fail: new V1ClientError("not_found", "no route", undefined, undefined, 404) });
    assert.match(text(m.host), /Send keys need a newer hub/);
    assert.ok(m.host.querySelector("[role=alert]") === null);
  });

  it("gives the send address with the hub's path prefix, or without one", async () => {
    for (const [pathname, address] of [
      ["/", "https://hub.example/v1/send"],
      ["/hub/", "https://hub.example/hub/v1/send"],
    ] as const) {
      const m = await open({ pathname });
      await create(m.host);
      assert.ok(
        [...m.host.querySelectorAll("code")].some((c) => c.textContent === address),
        address,
      );
      unmountView();
    }
  });

  it("makes no key until a wolf is chosen, when there is more than one", async () => {
    const m = await open({ wolves: ["scout", "ranger"] });
    const select = m.host.querySelector("select")!;
    assert.equal(select.value, "");
    assert.match(select.options[0]!.textContent ?? "", /Choose a wolf/);
    await type(m.host.querySelector("input")!, "Shortcut");
    assert.equal(btn(m.host, /Create send key/).disabled, true);
    await pick(select, "ranger");
    assert.equal(btn(m.host, /Create send key/).disabled, false);
    await create(m.host);
    assert.match(text(m.host), /can now send to ranger/);
  });

  it("preselects the only wolf", async () => {
    const m = await open();
    assert.equal(m.host.querySelector("select")!.value, "scout");
  });

  it("warns that a loopback send address only works on this computer, and not otherwise", async () => {
    for (const [origin, warns] of [
      ["http://localhost:3231", true],
      ["http://127.0.0.1:3231", true],
      ["http://127.8.9.10", true],
      ["http://[::1]:3231", true],
      ["https://hub.example", false],
    ] as const) {
      const m = await open({ origin });
      await create(m.host);
      assert.equal(/only works on this computer/.test(text(m.host)), warns, origin);
      unmountView();
    }
  });
});

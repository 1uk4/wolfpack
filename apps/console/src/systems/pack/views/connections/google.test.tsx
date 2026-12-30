import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import type { GoogleSetupProps } from "./google.tsx";

const { GoogleSetup } = await import("./google.tsx");

afterEach(unmountView);

const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "not-a-real-secret-123";

async function setup(over: Partial<GoogleSetupProps> & { saved?: boolean; answer?: Awaited<ReturnType<GoogleSetupProps["save"]>> } = {}) {
  const calls = { saved: [] as unknown[], ready: [] as unknown[] };
  const { saved, answer, ...props } = over;
  const m = await mountView(
    <GoogleSetup
      wolf="alpha"
      client={{ status: "ready", data: saved ? { set: true, clientId: ID } : { set: false }, asOf: null }}
      onRetry={() => {}}
      hasHub
      writes
      save={async (body) => {
        calls.saved.push(body);
        return answer ?? { ok: true };
      }}
      onReady={(choice) => void calls.ready.push(choice)}
      backHref="#/back"
      {...props}
    />,
    { hash: "#/", api: {} },
  );
  return { ...m, calls };
}

const click = async (el: Element | null | undefined) => {
  assert.ok(el, "element to click");
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};
const type = async (el: Element | null, value: string) => {
  assert.ok(el, "field to type in");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick();
  });
};
const pick = (host: Element, group: string, label: string) => {
  const set = [...host.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent === group);
  return click([...(set?.querySelectorAll("label") ?? [])].find((l) => l.querySelector("b")?.textContent === label)?.querySelector("input"));
};
const next = (host: Element) => button(host, /^Continue$/)!;
const secretField = (host: Element) => host.querySelector('input[type="password"]') as HTMLInputElement | null;
const toClientStep = async (host: Element) => {
  await click(next(host));
  await click(button(host, /^I have them$/));
};

describe("Google setup", () => {
  it("continues only with at least one of Gmail and Calendar, and hands over exactly what was chosen", async () => {
    const f = await setup({ saved: true });
    await pick(f.host, "Gmail", "Off");
    await pick(f.host, "Calendar", "Off");
    assert.equal(next(f.host).disabled, true);
    await pick(f.host, "Calendar", "Add and move events");
    await click(next(f.host));
    await pick(f.host, "Gmail", "Read and draft");
    await pick(f.host, "Calendar", "Off");
    await click(next(f.host));
    assert.deepEqual(f.calls.ready, [
      { gmail: "off", calendar: "move" },
      { gmail: "draft", calendar: "off" },
    ]);
  });

  it("says a hub is needed before anything is made at Google", async () => {
    const f = await setup({ hasHub: false });
    assert.match(text(f.host), /needs a Wolfpack hub/);
    assert.equal(next(f.host), undefined);
    assert.equal(f.host.querySelector('a[href*="google.com"]'), null);
  });

  it("skips the project steps when a project is saved, unless another one is asked for, with a warning", async () => {
    const f = await setup({ saved: true });
    await click(next(f.host));
    assert.equal(f.calls.ready.length, 1);
    await click(button(f.host, /^Use a different project$/));
    assert.match(text(f.host), /replaces the saved project for wolves that sign in later/);
    await click(next(f.host));
    assert.equal(f.calls.ready.length, 1);
    assert.match(text(f.host), /Make your Google project/);
  });

  it("opens Google without referrer or opener and asks to turn on only the chosen APIs", async () => {
    const f = await setup();
    await pick(f.host, "Calendar", "Off");
    await click(next(f.host));
    const links = [...f.host.querySelectorAll("a[target=_blank]")];
    assert.deepEqual(
      links.map((a) => a.getAttribute("href")),
      [
        "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true",
        "https://console.cloud.google.com/apis/library/gmail.googleapis.com",
      ],
    );
    for (const a of links) assert.equal(a.getAttribute("rel"), "noopener noreferrer");
  });

  const fill = async (host: Element) => {
    await toClientStep(host);
    await type(host.querySelector('input[type="text"]'), ` ${ID} `);
    await type(secretField(host), SECRET);
  };
  const leaked = (host: Element) =>
    host.innerHTML.includes(SECRET) || [...host.querySelectorAll("input")].some((i) => i.value.includes(SECRET)) || window.location.hash.includes(SECRET);

  it("saves the ID and secret, leaves no secret on the page and hands over the choice", async () => {
    const f = await setup();
    await fill(f.host);
    await click(next(f.host));
    assert.deepEqual(f.calls.saved, [{ clientId: ID, clientSecret: SECRET }]);
    assert.deepEqual(f.calls.ready, [{ gmail: "read", calendar: "read" }]);
    assert.equal(leaked(f.host), false);
  });

  it("clears the secret after a failed save and says so without repeating anything from the error", async () => {
    const f = await setup({ answer: { ok: false, error: { code: "internal", message: `bad ${SECRET}` } as { code: string } } });
    await fill(f.host);
    await click(next(f.host));
    assert.match(text(f.host), /were not saved/);
    assert.equal(leaked(f.host), false);
    assert.equal(f.calls.ready.length, 0);
  });

  it("does not send values that are not a Google Client ID and Secret", async () => {
    const f = await setup();
    await toClientStep(f.host);
    await type(f.host.querySelector('input[type="text"]'), "my-project");
    await type(secretField(f.host), SECRET);
    await click(next(f.host));
    assert.match(text(f.host), /ends in \.apps\.googleusercontent\.com/);
    assert.equal(f.calls.saved.length, 0);
    assert.equal(leaked(f.host), false);
  });

  it("shows that it is saving and cannot save twice", async () => {
    let calls = 0;
    const f = await setup({ save: () => (calls++, new Promise(() => {})) });
    await fill(f.host);
    await click(next(f.host));
    const saving = button(f.host, /^Saving…$/)!;
    assert.equal(saving.disabled, true);
    await click(saving);
    assert.equal(calls, 1);
  });

  it("goes no further while nothing can be saved", async () => {
    const f = await setup({ writes: false });
    assert.match(text(f.host), /can't reach the hub/);
    assert.equal(next(f.host).disabled, true);
  });

  it("shows loading, and a failed load with a way to retry", async () => {
    const loading = await setup({ client: { status: "loading" } });
    assert.match(text(loading.host), /Loading Google setup/);
    unmountView();
    let retried = 0;
    const failed = await setup({ client: { status: "error", message: "boom" }, onRetry: () => void retried++ });
    assert.equal(next(failed.host), undefined);
    await click(button(failed.host, /Retry/));
    assert.equal(retried, 1);
  });
});

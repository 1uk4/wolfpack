import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, useState } from "react";
import type { GoogleSetupProps } from "./google.tsx";

const { GoogleSetup } = await import("./google.tsx");

afterEach(unmountView);

const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "not-a-real-secret-123";

async function setup(over: Partial<GoogleSetupProps> & { saved?: boolean; answer?: Awaited<ReturnType<GoogleSetupProps["save"]>> } = {}) {
  const calls = { saved: [] as unknown[], ready: [] as unknown[] };
  const { saved, answer, ...props } = over;
  const initial: GoogleSetupProps["client"] = props.client ?? { status: "ready", data: saved ? { set: true, clientId: ID } : { set: false }, asOf: null };
  let setClient!: (c: GoogleSetupProps["client"]) => void;
  function Harness() {
    const [client, set] = useState(initial);
    setClient = set;
    return <GoogleSetup {...base} {...props} client={client} />;
  }
  const base: GoogleSetupProps = {
    wolf: "alpha",
    client: initial,
    onRetry: () => {},
    hasHub: true,
    writes: true,
    save: async (body) => {
      calls.saved.push(body);
      return answer ?? { ok: true };
    },
    onReady: (choice) => void calls.ready.push(choice),
    backHref: "#/back",
  };
  const m = await mountView(<Harness />, { hash: "#/", api: {} });
  const reload = (client: GoogleSetupProps["client"]) =>
    act(async () => {
      setClient(client);
      await tick();
    });
  return { ...m, calls, reload };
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
const submit = (host: Element, times = 1) =>
  act(async () => {
    const form = host.querySelector("form")!;
    assert.equal(form.querySelector('button[type="submit"]')?.hasAttribute("disabled"), false, "an enabled submit button");
    for (let i = 0; i < times; i++) {
      const view = form.ownerDocument.defaultView as unknown as { Event: typeof Event };
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    }
    await tick();
  });
const idField = (host: Element) => host.querySelector('input[type="text"]') as HTMLInputElement;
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
    assert.ok(f.host.querySelector('a[href*="google.com"]') === null);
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
    await submit(f.host);
    assert.deepEqual(f.calls.saved, [{ clientId: ID, clientSecret: SECRET }]);
    assert.deepEqual(f.calls.ready, [{ gmail: "read", calendar: "read" }]);
    assert.equal(leaked(f.host), false);
  });

  it("clears the secret after a failed save and says so without repeating anything from the error", async () => {
    const f = await setup({ answer: { ok: false, error: { code: "internal", message: `bad ${SECRET}` } as { code: string } } });
    await fill(f.host);
    await submit(f.host);
    assert.match(text(f.host), /were not saved/);
    assert.equal(leaked(f.host), false);
    assert.equal(f.calls.ready.length, 0);
  });

  it("does not send values that are not a Google Client ID and Secret", async () => {
    const f = await setup();
    await toClientStep(f.host);
    await type(f.host.querySelector('input[type="text"]'), "my-project");
    await type(secretField(f.host), SECRET);
    await submit(f.host);
    assert.match(text(f.host), /ends in \.apps\.googleusercontent\.com/);
    assert.equal(f.calls.saved.length, 0);
    assert.equal(idField(f.host).value, "");
    assert.equal(leaked(f.host), false);
  });

  const withClipboard = async (readText: () => Promise<string>, run: () => Promise<void>) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    try {
      await run();
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  };

  it("shows that it is saving and cannot save twice", async () => {
    await withClipboard(
      async () => "",
      async () => {
        let calls = 0;
        const f = await setup({ save: () => (calls++, new Promise(() => {})) });
        await fill(f.host);
        await submit(f.host);
        const saving = button(f.host, /^Saving…$/)!;
        assert.equal(saving.disabled, true);
        assert.ok(saving.querySelector('[data-testid="busy-spinner"]'), "a moving spinner");
        assert.equal(idField(f.host).disabled, true);
        assert.equal(secretField(f.host)!.disabled, true);
        for (const name of ["Client ID", "Client Secret"]) assert.equal(f.host.querySelector(`[aria-label="Paste ${name}"]`)!.hasAttribute("disabled"), true);
        await click(saving);
        assert.equal(calls, 1);
      },
    );
  });

  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    return { promise: new Promise<T>((r) => (resolve = r)), resolve };
  };
  type Answer = Awaited<ReturnType<GoogleSetupProps["save"]>>;
  const settle = <T,>(d: { resolve: (v: T) => void }, v: T) =>
    act(async () => {
      d.resolve(v);
      await tick();
    });

  it("saves once when the form is submitted twice", async () => {
    let calls = 0;
    const f = await setup({ save: () => (calls++, new Promise(() => {})) });
    await fill(f.host);
    await submit(f.host, 2);
    assert.equal(calls, 1);
  });

  it("empties the secret field again once the save succeeds", async () => {
    const answer = deferred<Answer>();
    const f = await setup({ save: () => answer.promise });
    await fill(f.host);
    await submit(f.host);
    secretField(f.host)!.value = SECRET;
    await settle(answer, { ok: true });
    assert.equal(secretField(f.host)!.value, "");
  });

  it("writes nothing from a clipboard read that finishes after a save or after leaving the step", async () => {
    const reads: ReturnType<typeof deferred<string>>[] = [];
    await withClipboard(
      () => (reads.push(deferred()), reads.at(-1)!.promise),
      async () => {
        const answer = deferred<Answer>();
        const f = await setup({ save: () => answer.promise });
        await fill(f.host);
        const paste = () => click(f.host.querySelector('[aria-label="Paste Client Secret"]'));
        await paste();
        await submit(f.host);
        await settle(reads[0]!, SECRET);
        assert.equal(secretField(f.host)!.value, "");
        await settle(answer, { ok: false, error: { code: "internal" } });
        await paste();
        const left = secretField(f.host)!;
        await click(button(f.host, /^Back$/));
        await settle(reads[1]!, SECRET);
        assert.equal(left.value, "");
      },
    );
  });

  it("ends in the normal error when saving throws at once", async () => {
    const f = await setup({
      save: () => {
        throw new Error("no");
      },
    });
    await fill(f.host);
    await submit(f.host);
    assert.match(text(f.host), /were not saved/);
    assert.equal(button(f.host, /^Saving…$/), undefined);
  });

  it("hands over the saved choice once when the client status reloads during the save", async () => {
    const answer = deferred<Answer>();
    let calls = 0;
    const f = await setup({ save: () => (calls++, answer.promise) });
    await pick(f.host, "Gmail", "Read and draft");
    await fill(f.host);
    await submit(f.host);
    await f.reload({ status: "loading" });
    assert.ok(button(f.host, /^Saving…$/), "still saving");
    await settle(answer, { ok: true });
    await f.reload({ status: "ready", data: { set: true, clientId: ID }, asOf: null });
    assert.equal(calls, 1);
    assert.deepEqual(f.calls.ready, [{ gmail: "draft", calendar: "read" }]);
  });

  it("keeps the choice when the client status fails during a save that fails", async () => {
    const answers: ReturnType<typeof deferred<Answer>>[] = [];
    const f = await setup({ save: () => (answers.push(deferred()), answers.at(-1)!.promise) });
    await pick(f.host, "Gmail", "Read and draft");
    await fill(f.host);
    await submit(f.host);
    await f.reload({ status: "error", message: "boom" });
    await settle(answers[0]!, { ok: false, error: { code: "internal" } });
    assert.match(text(f.host), /were not saved/);
    await type(secretField(f.host), SECRET);
    await submit(f.host);
    await settle(answers[1]!, { ok: true });
    assert.deepEqual(f.calls.ready, [{ gmail: "draft", calendar: "read" }]);
  });

  it("moves focus to the new step's heading, but not on first load", async () => {
    const focused: (string | null)[] = [];
    const proto = (window as unknown as { HTMLElement: { prototype: { focus?: () => void } } }).HTMLElement.prototype;
    const original = proto.focus;
    proto.focus = function (this: Element) {
      focused.push(this.textContent);
    };
    try {
      const f = await setup();
      assert.deepEqual(focused, []);
      await toClientStep(f.host);
      await click(button(f.host, /^Back$/));
      assert.deepEqual(focused, ["Make your Google project", "Copy two things from Google", "Make your Google project"]);
    } finally {
      proto.focus = original;
    }
  });

  it("warns about drafts it cannot change only when drafting is chosen, and names the account to use", async () => {
    const f = await setup();
    assert.match(text(f.host), /Sending is always off: this connection can never send email\./);
    assert.doesNotMatch(text(f.host), /can't change a draft/);
    await pick(f.host, "Gmail", "Read and draft");
    assert.match(text(f.host), /can't change a draft that has formatting or attachments/);
    await click(next(f.host));
    assert.match(text(f.host), /use the Google account whose mail and calendar you want to connect/i);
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

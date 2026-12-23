/** Seam: the desktop update banner and the app update state hook, driven through an injected app bridge (UP-01.6, UP-02.1, UP-04.1). */
import { mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";

const { DesktopUpdateBanner, BANNER_DISMISS_KEY } = await import("./desktop-update-banner.tsx");
const { AppBridgeContext } = await import("./app-bridge.ts");

const mem = new Map<string, string>();
Object.assign(window, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
});

type Step = { type: string; status?: string; [k: string]: unknown };
function bridge(seed: Step | null) {
  let push: ((s: Step) => void) | null = null;
  const calls = { install: 0 };
  const b = {
    onUpdateStatus: (cb: (s: Step) => void) => {
      push = cb;
      return () => {
        push = null;
      };
    },
    getUpdateState: async () => seed,
    installUpdate: () => {
      calls.install++;
    },
  };
  return {
    b,
    calls,
    emit: (s: Step) =>
      act(async () => {
        push?.(s);
        await tick();
      }),
  };
}
const view = (b: unknown) => (
  <AppBridgeContext.Provider value={b as never}>
    <DesktopUpdateBanner />
  </AppBridgeContext.Provider>
);
const click = (host: Element, sel: string) =>
  act(async () => {
    (host.querySelector(sel) as HTMLElement).click();
    await tick();
  });

beforeEach(() => window.localStorage.clear());
afterEach(unmountView);

describe("desktop update banner", () => {
  it("renders nothing in a browser (no bridge)", async () => {
    const { host } = await mountView(view(null), { hash: "#/", api: {} });
    assert.equal(host.querySelector("[data-testid=update-banner]"), null);
  });

  it("shows the version and installs on Restart when the downloaded push arrives", async () => {
    const { b, calls, emit } = bridge(null);
    const { host } = await mountView(view(b), { hash: "#/", api: {} });
    assert.equal(host.querySelector("[data-testid=update-banner]"), null);
    await emit({ type: "downloaded", status: "downloaded", version: "0.4.2" });
    assert.match(text(host), /Wolfpack 0\.4\.2 is ready, restart to update/);
    await click(host, "[data-testid=update-restart]");
    assert.equal(calls.install, 1);
  });

  it("shows for a window opened after the download (seed state ready) and the X hides it per version", async () => {
    const { b, emit } = bridge({ type: "downloaded", version: "0.4.2" });
    const first = await mountView(view(b), { hash: "#/", api: {} });
    assert.match(text(first.host), /0\.4\.2 is ready/);
    await click(first.host, "button[aria-label=Dismiss]");
    assert.equal(first.host.querySelector("[data-testid=update-banner]"), null);
    assert.equal(window.localStorage.getItem(BANNER_DISMISS_KEY), "0.4.2");
    unmountView();
    const again = bridge({ type: "downloaded", version: "0.4.2" });
    const second = await mountView(view(again.b), { hash: "#/", api: {} });
    assert.equal(second.host.querySelector("[data-testid=update-banner]"), null);
    await again.emit({ type: "downloaded", status: "downloaded", version: "0.4.3" });
    assert.match(text(second.host), /0\.4\.3 is ready/);
    void emit;
  });
});

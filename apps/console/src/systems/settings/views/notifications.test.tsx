import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { NotificationsSection } = await import("./notifications.tsx");

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  unmountView();
  delete g["Notification"];
  delete (window as unknown as Record<string, unknown>)["PushManager"];
  delete (navigator as unknown as Record<string, unknown>)["serviceWorker"];
});

describe("the notification switch", () => {
  it("says so, with Retry, while the hub has push off", async () => {
    (window as unknown as Record<string, unknown>)["PushManager"] = {};
    g["Notification"] = { permission: "default" };
    Object.assign(navigator, { serviceWorker: { getRegistration: async () => undefined } });
    const off = new V1ClientError("not_configured", "push is off", undefined, undefined, 409);
    const m = await mountView(<NotificationsSection />, { hash: "#/", api: { push: { status: async () => Promise.reject(off) } } });
    assert.match(text(m.host), /Notifications are not available on this hub right now\./);
    assert.ok(button(m.host, /Retry/));
  });

  it("asks for permission within the click itself, then stays busy", async () => {
    let asked = 0;
    g["Notification"] = { permission: "default", requestPermission: () => (asked++, new Promise(() => {})) };
    (window as unknown as Record<string, unknown>)["PushManager"] = {};
    Object.assign(navigator, { serviceWorker: { getRegistration: async () => undefined } });
    const m = await mountView(<NotificationsSection />, { hash: "#/", api: { push: { status: async () => ({ publicKey: "AQID", subscribed: false }) } } });
    const toggle = m.host.querySelector("[role=switch]") as HTMLButtonElement;
    await act(async () => {
      toggle.dispatchEvent(new window.Event("click", { bubbles: true }));
      // Nothing may be awaited first: iOS refuses a request that does not come from the tap.
      assert.equal(asked, 1);
      await tick(15, { settle: false });
    });
    assert.equal(toggle.disabled, true);
  });
});

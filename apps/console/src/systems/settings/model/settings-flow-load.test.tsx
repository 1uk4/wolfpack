import { act } from "react";
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, it } from "node:test";
import { CORE_SYSTEM_MAPS } from "@wolfpack/protocol";

let offline = true;
registerHooks({
  resolve(spec, context, next) {
    if (offline && spec.startsWith("elkjs")) throw new Error("offline");
    return next(spec, context);
  },
});
const { Flow } = await import("../views/how-it-works.tsx");
afterEach(unmountView);

const until = async (done: () => boolean): Promise<void> => {
  for (let k = 0; k < 100 && !done(); k++)
    await act(async () => {
      await tick(30, { settle: false });
    });
};

it("shows an error with Retry when the layout library fails to load, and draws the map on retry", async () => {
  const map = CORE_SYSTEM_MAPS.find((m) => m.layout !== "stack")!;
  const { host } = await mountView(<Flow map={map} ids={null} onOpen={() => {}} />, { hash: "#/settings?page=how", api: {} });
  const retry = (): HTMLElement | undefined => [...host.querySelectorAll<HTMLElement>('[role="alert"] button')].find((b) => b.textContent === "Retry");
  await until(() => !!retry());
  assert.ok(retry(), "the failed load offers Retry");
  offline = false;
  await act(async () => {
    retry()!.click();
  });
  await until(() => host.querySelectorAll("[data-layout-h]").length > 0);
  assert.ok(host.querySelector('[role="alert"]') === null, "the error is gone");
  assert.ok(host.querySelectorAll("path[marker-end]").length > 0, "edges are drawn");
});

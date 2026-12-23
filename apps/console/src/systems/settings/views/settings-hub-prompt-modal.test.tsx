import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";

const { HowItWorks } = await import("./how-it-works.tsx");
afterEach(unmountView);

const hash = "#/settings?page=how&map=kb-curator&node=produce";
const wolves = { wolves: { list: async () => ({ items: [{ id: "alpha", name: "alpha" }], next: null }) }, prompts: { list: async () => ({ prompts: [] }) } };

it("opens a KB curator step's hub prompt read-only, with no Edit", async () => {
  const settings = {
    get: async () => ({
      version: "1",
      prompts: [{ id: "sweep.produce", group: "KB sweep", label: "Write the entry (produce)", text: "You write KB entries." }],
      config: {},
    }),
  };
  const m = await mountView(<HowItWorks promptsHref="#/settings?page=prompts" />, { hash, api: { ...wolves, settings } });
  await tick(50);
  const t = text(document.body);
  assert.match(t, /You write KB entries\./);
  assert.match(t, /hub · read-only/);
  assert.doesNotMatch(t, /not viewable yet/);
  assert.equal(
    [...document.body.querySelectorAll("button")].some((b) => /^Edit$/.test(b.textContent ?? "")),
    false,
  );
  void m;
});

it("shows a calm retryable message when the hub can't be reached", async () => {
  const settings = {
    get: async () => {
      throw new V1ClientError("unavailable", "down", undefined, undefined, 503);
    },
  };
  await mountView(<HowItWorks promptsHref="#/settings?page=prompts" />, { hash, api: { ...wolves, settings } });
  await tick(50);
  const t = text(document.body);
  assert.match(t, /Retry/);
  assert.doesNotMatch(t, /sweep\.|\/v1/);
});

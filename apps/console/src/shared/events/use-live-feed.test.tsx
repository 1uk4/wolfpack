/** The live feed hook over the real event hub: the presence snapshot seeds it, a pack.activity frame adds a line, and two mounts (strict mode doubles each) share one activity stream. */
import React, { act, StrictMode } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { useLiveFeed } = await import("../../systems/activity/api/use-live-feed.ts");
const { EventHubProvider } = await import("./index.ts");
const { createEventHub } = await import("./hub.ts");

const actor = { kind: "wolf", wolf: "howler", threadId: "howler/t1", title: "Fix it" };
const snapshot = {
  v: 1,
  pack: "p",
  at: Date.now(),
  wolves: [],
  subagents: [],
  owner: [],
  threads: [{ expiresAt: Date.now() + 60_000, event: { v: 1, id: "s1", pack: "p", ts: Date.now() - 30_000, ttlMs: 60_000, actor, verb: "thread-active" } }],
};

function Probe({ load, id }: { load: Parameters<typeof useLiveFeed>[0]; id: string }) {
  const lines = useLiveFeed(load);
  return (
    <ul id={id}>
      {lines.map((l) => (
        <li key={l.key}>{l.text}</li>
      ))}
    </ul>
  );
}

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("useLiveFeed", () => {
  it("seeds from presence, adds a line per pack.activity frame, and two mounts open one activity stream", async () => {
    const opens: Array<{ activity: boolean }> = [];
    let push: ((ev: unknown) => void) | undefined;
    const hub = createEventHub({
      open: (a) => {
        opens.push({ activity: a.activity });
        const queue: unknown[] = [];
        let wake: (() => void) | undefined;
        push = (ev) => {
          queue.push(ev);
          wake?.();
        };
        return {
          async *[Symbol.asyncIterator]() {
            for (;;) {
              while (queue.length === 0)
                await new Promise<void>((r) => {
                  wake = r;
                  a.signal.addEventListener("abort", () => r(), { once: true });
                });
              if (a.signal.aborted) return;
              yield queue.shift();
            }
          },
        };
      },
    });
    const client = (async () => snapshot) as never;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <StrictMode>
          <EventHubProvider hub={hub}>
            <Probe load={client} id="a" />
            <Probe load={client} id="b" />
          </EventHubProvider>
        </StrictMode>,
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(hub.activeTopics().includes("pack.activity"), true);
    assert.equal(opens.at(-1)?.activity, true);
    assert.equal(document.querySelector("#a li")?.textContent, "howler · started working Fix it");
    await act(async () => {
      push!({
        type: "pack.activity",
        event: {
          v: 1,
          id: "e2",
          pack: "p",
          ts: Date.now(),
          ttlMs: 60_000,
          actor,
          verb: "shipped",
          target: { kind: "work-item", id: "work-d-Abc1234", title: "Ship" },
        },
      });
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.deepEqual(
      [...document.querySelectorAll("#b li")].map((li) => li.textContent),
      ["howler · started working Fix it", "howler · shipped Ship"],
    );
    assert.equal(document.querySelectorAll("#a li").length, 2);
    await act(async () => root!.unmount());
    root = null;
    assert.equal(hub.activeTopics().includes("pack.activity"), false);
    hub.close();
  });
});

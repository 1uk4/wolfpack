/** The route stepper in the graph pane (GR-11): the step indicator, the arrow buttons at the ends of the route, and a choice at a parallel step. */
import { mountView, unmountView } from "../../../testing/mount-view.tsx";
import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeWorkRoute, cursorNext, startCursor } from "./work-route.ts";
import { RouteNav } from "../views/graph-route-nav.tsx";

// Two tasks both needed by a feature: a parallel step, then the feature.
const nodes = [
  { id: "F", kind: "feature", stage: "in_build" },
  { id: "A", kind: "task", stage: "in_build", parent: "F" },
  { id: "B", kind: "task", stage: "planned", parent: "F" },
];
const route = computeWorkRoute(nodes, "F", { parentMode: "exit" });
const nav = (cursor = startCursor(route)) => ({
  route,
  cursor,
  label: (id: string) => `Name ${id}`,
  stage: (id: string) => (id === "A" ? "in_build" : "planned"),
  onCursor: () => {},
});

describe("RouteNav", () => {
  it("shows the step count and stage, disables Previous on the first step and Next on the last", () => {
    const first = renderToStaticMarkup(<RouteNav nav={nav()} />);
    assert.match(first, new RegExp(`Step 1 of ${route.steps.length}`));
    assert.match(first, /aria-label="Previous step"[^>]*disabled/);
    let c = startCursor(route);
    for (let i = 0; i < route.steps.length; i++) c = cursorNext(route, c);
    const last = renderToStaticMarkup(<RouteNav nav={nav(c)} />);
    assert.match(last, /aria-label="Next step"[^>]*disabled/);
  });

  it("offers a choice of the step's nodes, by name, at a parallel step", () => {
    const i = route.steps.findIndex((s) => s.parallel);
    assert.ok(i >= 0, "the fixture has a parallel step");
    let c = startCursor(route);
    while (c.step < i) c = cursorNext(route, c);
    const out = renderToStaticMarkup(<RouteNav nav={nav(c)} />);
    assert.ok(out.includes("Name A") && out.includes("Name B"));
  });

  it("the right and left arrow keys step the route forward and back", async () => {
    function Stepper() {
      const [cursor, setCursor] = useState(startCursor(route));
      return <RouteNav nav={{ ...nav(cursor), onCursor: setCursor }} />;
    }
    const m = await mountView(<Stepper />, { hash: "#/graph", api: {} });
    const press = (key: string) =>
      act(async () => {
        const e = Object.assign(new window.Event("keydown", { cancelable: true }), { key });
        document.dispatchEvent(e);
      });
    assert.match(m.host.textContent ?? "", /Step 1 of/);
    await press("ArrowRight");
    assert.match(m.host.textContent ?? "", /Step 2 of/);
    await press("ArrowLeft");
    assert.match(m.host.textContent ?? "", /Step 1 of/);
  });
});

afterEach(unmountView);

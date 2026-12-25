/** The graph settings panel (GR-16): the simple sections up front, Live activity only while Live is on, and the Advanced Live tuning. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphSettingsPanel } from "./graph-settings-panel.tsx";
import { DEFAULT_RENDER_SETTINGS } from "../model/render-settings.ts";

const render = (live: boolean) =>
  renderToStaticMarkup(
    <GraphSettingsPanel
      settings={{ ...DEFAULT_RENDER_SETTINGS, live: { ...DEFAULT_RENDER_SETTINGS.live, enabled: live } }}
      changeSettings={() => {}}
      domains={[{ name: "acme", label: "Acme" }]}
    />,
  );

describe("graph-settings-panel", () => {
  it("shows Show, Layout and Advanced, and the Live activity card only while Live is on", () => {
    const on = render(true);
    for (const t of ["Spread", "Region softness", "Work items", "Labels", "Live activity", "Advanced", "Motion"]) assert.ok(on.includes(t), t);
    for (const t of ["All domains", "All wolves", "Workspaces"]) assert.ok(on.includes(t), t);
    assert.ok(!render(false).includes("Live activity"));
  });

  it("orders the sections Show, Labels, Look, Layout, Live, Groups, Advanced with one clusterLabels control and no Bitmap control", () => {
    const html = renderToStaticMarkup(
      <GraphSettingsPanel
        settings={{ ...DEFAULT_RENDER_SETTINGS, live: { ...DEFAULT_RENDER_SETTINGS.live, enabled: true } }}
        changeSettings={() => {}}
        groups={{ groups: [] }}
        changeGroups={() => {}}
      />,
    );
    const heads = ["Show", "Labels", "Look", "Layout", "Live activity", "Groups", "Advanced"].map((h) => html.indexOf(`data-section="${h}"`));
    assert.ok(
      heads.every((i) => i >= 0),
      String(heads),
    );
    assert.deepEqual(
      [...heads].sort((a, b) => a - b),
      heads,
    );
    const labels = html.slice(heads[1], heads[2]);
    for (const t of ["Labels from zoom", "Section depth step", "Label size", "Region name size"]) assert.ok(labels.includes(t), t);
    assert.equal((html.match(/data-writes="clusterLabels"/g) ?? []).length, 1);
    assert.ok(!html.includes("Bitmap"));
  });

  it("mounts the Groups editor only when groups are supplied (GR-14)", () => {
    const bare = renderToStaticMarkup(<GraphSettingsPanel settings={DEFAULT_RENDER_SETTINGS} changeSettings={() => {}} />);
    const withGroups = renderToStaticMarkup(
      <GraphSettingsPanel
        settings={DEFAULT_RENDER_SETTINGS}
        changeSettings={() => {}}
        groups={{ groups: [] }}
        changeGroups={() => {}}
        domains={[{ name: "acme", label: "Acme" }]}
      />,
    );
    assert.ok(!bare.includes("Create group"));
    assert.ok(withGroups.includes('aria-label="Create group"'));
  });

  it("renders every slider, Advanced included, with the one shared slim-track row", () => {
    const html = render(true);
    const ranges = html.match(/<input[^>]*type="range"[^>]*>/g) ?? [];
    assert.ok(ranges.length >= 10, String(ranges.length));
    assert.ok(ranges.every((r) => r.includes('class="graph-range"')));
    for (const l of ["Region softness", "Spread", "Fade-out", "Subagent pull"])
      assert.ok(new RegExp(`<input[^>]*aria-label="${l}"[^>]*type="range"|<input[^>]*type="range"[^>]*aria-label="${l}"`).test(html), l);
  });
});

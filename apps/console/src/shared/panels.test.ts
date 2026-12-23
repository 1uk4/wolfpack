import { Fragment } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { panelViewsOf } from "./panels.tsx";
import type { SystemManifest } from "./manifest.ts";

const sys = (id: string, group: string | undefined, panel?: { id: string; order?: number }, required = false) =>
  ({
    id,
    required,
    nav: group ? [{ label: id, icon: Fragment, route: "x", group }] : [],
    panel: panel ? { id: panel.id, label: panel.id, order: panel.order, view: Fragment } : undefined,
  }) as unknown as SystemManifest;

describe("panelViewsOf", () => {
  const all = [
    sys("activity", "knowledge", { id: "activity", order: 10 }),
    sys("knowledge", "knowledge", { id: "kb", order: 30 }),
    sys("memory", "knowledge", { id: "memory", order: 20 }),
    sys("work", "work", { id: "work" }),
    sys("usage", "knowledge"),
  ];
  it("lists the panels of the group, ordered by `order`, skipping other groups and systems without a panel", () => {
    assert.deepEqual(
      panelViewsOf(all, [], "knowledge").map((p) => p.id),
      ["activity", "memory", "kb"],
    );
  });
  it("leaves out the panel of a disabled system, but never of a required one", () => {
    assert.deepEqual(
      panelViewsOf(all, ["memory"], "knowledge").map((p) => p.id),
      ["activity", "kb"],
    );
    const req = [sys("knowledge", "knowledge", { id: "kb" }, true)];
    assert.deepEqual(
      panelViewsOf(req, ["knowledge"], "knowledge").map((p) => p.id),
      ["kb"],
    );
  });
});

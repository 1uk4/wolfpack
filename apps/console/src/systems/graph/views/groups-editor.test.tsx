/** The groups editor (GR-14.3): its controls carry the spec's aria-labels, and a domain already in a group is not offered again. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GroupsEditor } from "./groups-editor.tsx";

const domains = [
  { name: "globex", label: "Globex" },
  { name: "initech", label: "Initech" },
];
const groups = { groups: [{ id: "g1", name: "Acme", color: null, icon: null, domains: ["globex"] }] };

describe("groups-editor", () => {
  it("labels every control and offers only domains not yet in the group", () => {
    const out = renderToStaticMarkup(<GroupsEditor groups={groups} changeGroups={() => {}} domains={domains} />);
    for (const l of [
      "Group name, Acme",
      "Colour of Acme",
      "Icon of Acme",
      "Delete group Acme",
      "Remove Globex from Acme",
      "Add a domain to Acme",
      "New group name",
      "Create group",
    ]) {
      assert.ok(out.includes(`aria-label="${l}"`), l);
    }
    assert.ok(out.includes('<option value="initech">Initech</option>'));
    assert.ok(!out.includes('<option value="globex">'));
    assert.ok(out.includes("Groups only draw a bubble around domains. Nothing else changes."));
  });
});

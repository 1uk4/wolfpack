import { dom } from "../../testing/dom.ts";
/** Seam: GroupSwitch (the Work page's Items · Workspaces strip) rendered inside SystemsProvider, and the sidebar's link count with Workspaces in the manifests. */
import { renderToStaticMarkup } from "react-dom/server";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { GroupSwitch } = await import("./group-tabs.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
const { sidebarNav, groupOfPath } = await import("./sidebar.tsx");

const icon = () => null;
const systems = [
  {
    id: "thread",
    required: true,
    links: {},
    nav: [{ label: "Threads", icon, route: "threads", group: "threads" }],
    routes: [{ id: "threads", path: "/threads", title: "Threads" }],
  },
  {
    id: "workspaces",
    required: false,
    links: {},
    nav: [{ label: "Workspaces", icon, route: "workspaces", phone: "bar", group: "work" }],
    routes: [{ id: "workspaces", path: "/workspaces", title: "Workspaces" }],
  },
  {
    id: "work",
    required: false,
    links: {},
    nav: [{ label: "Work", icon, route: "work", group: "work" }],
    routes: [{ id: "work", path: "/work", title: "Work" }],
  },
  {
    id: "settings",
    required: false,
    links: {},
    nav: [{ label: "Settings", icon, route: "settings", group: "settings" }],
    routes: [{ id: "settings", path: "/settings", title: "Settings" }],
  },
] as never;

describe("GroupSwitch", () => {
  for (const [route, active, other] of [
    ["work", "Items", "Workspaces"],
    ["workspaces", "Workspaces", "Items"],
  ] as const) {
    it(`on ${route} lists Items then Workspaces as links with ${active} current`, () => {
      const host = dom.window.document.createElement("div");
      host.innerHTML = renderToStaticMarkup(
        <SystemsProvider systems={systems} hidden={[]}>
          <GroupSwitch group="work" current={route} />
        </SystemsProvider>,
      );
      const links = [...host.querySelectorAll("nav[aria-label='work pages'] a")];
      assert.deepEqual(
        links.map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]),
        [
          ["Items", "#/work", route === "work" ? "page" : null],
          ["Workspaces", "#/workspaces", route === "workspaces" ? "page" : null],
        ],
      );
      assert.equal(links.find((a) => a.textContent === other)?.getAttribute("aria-current"), null);
    });
  }

  it("leaves out a system switched off in settings, except on its own page", () => {
    const labels = (current: string) => {
      const host = dom.window.document.createElement("div");
      host.innerHTML = renderToStaticMarkup(
        <SystemsProvider systems={systems} hidden={["workspaces"]}>
          <GroupSwitch group="work" current={current} />
        </SystemsProvider>,
      );
      return [...host.querySelectorAll("a")].map((a) => a.textContent);
    };
    assert.deepEqual(labels("work"), []);
    assert.deepEqual(labels("workspaces"), ["Items", "Workspaces"]);
  });

  it("adds no sidebar link for Workspaces and lights Work on /workspaces", () => {
    assert.deepEqual(
      sidebarNav(systems).map((i) => i.label),
      ["Threads", "Work", "Settings"],
    );
    assert.equal(groupOfPath(systems, "/workspaces"), "work");
  });
});

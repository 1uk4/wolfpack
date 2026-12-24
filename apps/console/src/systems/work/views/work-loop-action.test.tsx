import { button, mountView, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

const { WorkPage } = await import("./index.tsx");
const loops = (await import("../../loops/index.ts")).default;
const { SystemsContext } = await import("../../../shared/slots.tsx");

afterEach(unmountView);

const ID = "work-alpha-Task001";
const item = { id: ID, title: "Write tests", kind: "task", stage: "in_build", domain: "alpha", dependsOn: [] as string[], loop: null };

it("keeps Make it a loop on an item whose hub says loop: null", async () => {
  const api = {
    workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
    wolves: { list: async () => ({ items: [], next: null }) },
    work: {
      list: async () => ({ items: [item], next: null }),
      listRequests: async () => ({ requests: [] }),
      get: async () => ({ item, body: "", etag: "1.1" }),
      getRecord: async () => {
        throw Object.assign(new Error("none"), { code: "not_found" });
      },
      listLoops: async () => ({ timezone: "UTC", items: [] }),
    },
  };
  const m = await mountView(
    <SystemsContext.Provider value={[loops] as never}>
      <WorkPage />
    </SystemsContext.Provider>,
    { hash: `#/work?id=${ID}`, api },
  );
  assert.ok(button(m.host, /Make it a loop/));
});

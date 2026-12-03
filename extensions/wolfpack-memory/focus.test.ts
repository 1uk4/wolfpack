/** The bound item: the SDK's thread focus first, the local binding while the focus routes are unavailable (decision 0040). */
import { describe, expect, it } from "vitest";
import { V1ClientError } from "@wolfpack/client";
import { WorkClient } from "./work-client.js";
import { resolveFocus, type FocusSource } from "./focus.js";

const local = async () => ({ taskId: "work-demo-LOCAL01", domain: "demo" });
const from = (workspace: string, itemId: string) => ({ taskId: itemId, domain: workspace });
const src = (get: FocusSource["getFocus"]): FocusSource => ({ getFocus: get, setFocus: async () => ({}), clearFocus: async () => ({}) });

describe("resolveFocus", () => {
  it("answers from the SDK focus when the hub has one", async () => {
    const s = src(async () => ({ workspace: "demo", itemId: "work-demo-HUB0001" }));
    expect(await resolveFocus(s, "7", local, from)).toEqual({ taskId: "work-demo-HUB0001", domain: "demo" });
  });

  it("falls back to the local binding when the focus route is unavailable (owner F13), and when the hub holds no focus", async () => {
    const down = src(async () => { throw new V1ClientError("unavailable", "GET /v1/threads/:id/focus needs F13"); });
    expect(await resolveFocus(down, "7", local, from)).toEqual({ taskId: "work-demo-LOCAL01", domain: "demo" });
    const none = src(async () => ({ workspace: null, itemId: null }));
    expect(await resolveFocus(none, "7", local, from)).toEqual({ taskId: "work-demo-LOCAL01", domain: "demo" });
  });

  it("the real SDK client answers unavailable for focus today, so the local binding stands", async () => {
    const real = new WorkClient("http://127.0.0.1:1", "tok", 500, undefined, "alpha").focusSource();
    expect(await resolveFocus(real, "7", local, from)).toEqual({ taskId: "work-demo-LOCAL01", domain: "demo" });
  });
});

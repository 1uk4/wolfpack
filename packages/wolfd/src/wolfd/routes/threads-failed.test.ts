import { afterEach, describe, expect, it, vi } from "vitest";
import { threadsRoutes } from "./threads.js";

afterEach(() => vi.useRealTimers());

describe("GET /v1/threads", () => {
  it("lists recently failed helpers only when asked with failed=1", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-10T00:00:00Z") });
    const child = (id: string, state: string, finishedAt: string) => ({ id, kind: "subagent", state, finishedAt });
    const summaries = [
      { id: "home", kind: "home" },
      child("fresh", "failed", "2027-01-04T00:00:00Z"),
      child("old", "failed", "2027-01-02T00:00:00Z"),
      child("done", "done", "2027-01-09T00:00:00Z"),
    ];
    const list = threadsRoutes().find((r) => r.key === "GET /v1/threads")!;
    const ids = async (query: string) => {
      let body: { items: { id: string }[] } = { items: [] };
      await list.handler({
        url: new URL(`http://w/v1/threads${query}`),
        svc: { name: "w", checkWolf() {}, threads: { summaries: () => summaries, withWorkspace: async (s: unknown) => s } },
        json: (_status: number, b: never) => void (body = b),
      } as never);
      return body.items.map((i) => i.id);
    };
    expect(await ids("")).toEqual(["home"]);
    expect(await ids("?failed=1")).toEqual(["home", "fresh"]);
  });
});

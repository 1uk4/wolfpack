import { describe, expect, it } from "vitest";
import { parseRecord } from "./record.js";

const base = { v: 1, t: 1000, src: "console", kind: "span", name: "request" };

describe("parseRecord", () => {
  it("accepts a record made of the listed fields", () => {
    const ids = { thread: "wolf-a/thr_a1", msg: "m-2", seq: 7, item: "i3" };
    const record = { ...base, ms: 12.5, bytes: 40, trace: "tr-1", ids, tags: { route: "/v1/threads/:id", stage: "apply" } };
    expect(parseRecord(record)).toEqual(record);
  });

  it.each([
    ["an unlisted field", { text: "hello" }],
    ["an unlisted id", { ids: { token: "abc" } }],
    ["an unlisted tag", { tags: { url: "x" } }],
    ["free text as a name", { name: "please fix the bug" }],
    ["free text as an id", { ids: { msg: "two words" } }],
    ["a file path as an id", { ids: { item: "/home/someone/notes.txt" } }],
    ["a URL with a query as a route", { tags: { route: "/v1/events?token=abc" } }],
    ["an id inside a route", { tags: { route: "/v1/threads/thr_9f2c41" } }],
    ["an unknown source", { src: "browser" }],
    ["a duration that is not a number", { ms: "12" }],
  ])("refuses %s", (_label, change) => {
    expect(parseRecord({ ...base, ...change })).toBeUndefined();
  });
});

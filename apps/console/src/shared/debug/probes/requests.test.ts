import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { V1_ROUTES } from "@wolfpack/protocol";
import { parseRecord } from "@wolfpack/debug";
import type { Fact } from "../probe";
import { requests } from "./requests";

const record = (urls: string[], extra: object = {}): Fact[] => {
  const real = globalThis.PerformanceObserver;
  globalThis.PerformanceObserver = class {
    constructor(private readonly on: (list: { getEntries(): object[] }) => void) {}
    observe() {
      this.on({ getEntries: () => urls.map((name) => ({ name, startTime: 1, duration: 20, encodedBodySize: 300, ...extra })) });
    }
  } as unknown as typeof PerformanceObserver;
  const facts: Fact[] = [];
  try {
    requests((f) => facts.push(f));
  } finally {
    globalThis.PerformanceObserver = real;
  }
  return facts;
};

describe("requests probe", () => {
  it("records an API request under its route pattern, without ids or query in the route", () => {
    const [fact, ...rest] = record([
      "http://127.0.0.1:3231/v1/threads/wolf-a%2Fthr_9f2c41?limit=5&token=abc",
      "http://127.0.0.1:3231/_next/static/chunk.js",
      "http://127.0.0.1:3231/__debug/records",
    ]);
    assert.deepEqual(rest, []);
    assert.deepEqual(
      { ...fact, t: 0 },
      { t: 0, kind: "span", name: "request", ms: 20, bytes: 300, ids: { thread: "wolf-a/thr_9f2c41" }, tags: { route: "/v1/threads/:id" } },
    );
  });

  it("keeps the trace the hub put on its answer, and nothing else from that header", () => {
    const traced = (description: string) => record(["http://h/v1/work"], { serverTiming: [{ name: "trace", description }] })[0]!.trace;
    assert.equal(traced("0123456789abcdef"), "0123456789abcdef");
    assert.equal(traced("some text of a reply"), undefined);
  });

  it("drops a thread id the record shape refuses, and keeps the request", () => {
    const [fact] = record(["http://h/v1/threads/~x"]);
    assert.equal(fact!.ids, undefined);
    assert.ok(parseRecord({ v: 1, src: "console", ...fact }));
  });

  it("names every hub route with a pattern the record shape accepts, and an unknown path without one", () => {
    const urls = V1_ROUTES.filter((r) => r.path !== "/pair").map((r) => `http://h${r.path.replace(/:[A-Za-z]+/g, "x1")}`);
    const facts = record([...urls, "http://h/v1/nope/secret-name"]);
    assert.equal(facts.length, urls.length + 1);
    assert.deepEqual(
      facts.filter((f) => !parseRecord({ v: 1, src: "console", ...f })),
      [],
    );
    assert.equal(facts.at(-1)!.tags, undefined);
  });
});

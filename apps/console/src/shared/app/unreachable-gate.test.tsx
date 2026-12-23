import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createConnectionStore } from "./connection.ts";
import { createUnreachableGate } from "./unreachable-gate.ts";
import { UnreachablePage } from "./unreachable-page.tsx";

describe("unreachable gate", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 }));
  afterEach(() => mock.timers.reset());
  const make = () => {
    const connection = createConnectionStore();
    return { connection, gate: createUnreachableGate({ connection }) };
  };

  it("shows the page at once when the first contact fails (cold open)", () => {
    const { connection, gate } = make();
    assert.equal(gate.get(), "pending");
    connection.report("fail");
    assert.equal(gate.get(), "page");
  });

  it("shows neither app nor page while the first probe is pending, then the app on success", () => {
    const { connection, gate } = make();
    mock.timers.tick(7_000);
    assert.equal(gate.get(), "pending");
    connection.report("ok");
    assert.equal(gate.get(), "app");
  });

  it("shows the page when the first probe hangs past the cap", () => {
    const { gate } = make();
    mock.timers.tick(8_100);
    assert.equal(gate.get(), "page");
  });

  it("keeps the banner for a blip, shows the page after 30 s, and recovery returns to the app", () => {
    const { connection, gate } = make();
    connection.report("ok");
    connection.report("fail");
    mock.timers.tick(29_000);
    assert.equal(gate.get(), "app");
    mock.timers.tick(1_500);
    assert.equal(gate.get(), "page");
    connection.report("ok");
    assert.equal(gate.get(), "app");
  });

  it("a recovery before 30 s just clears the banner", () => {
    const { connection, gate } = make();
    connection.report("ok");
    connection.report("fail");
    mock.timers.tick(10_000);
    connection.report("ok");
    mock.timers.tick(60_000);
    assert.equal(gate.get(), "app");
  });
});

describe("unreachable page", () => {
  it("shows steps and Retry and none of the pack's private data", () => {
    const html = renderToStaticMarkup(<UnreachablePage onRetry={async () => false} />);
    assert.match(html, /reach your pack/);
    assert.match(html, /Retry/);
    assert.doesNotMatch(html.replaceAll("http://www.w3.org/2000/svg", ""), /https?:\/\/|\d+\.\d+\.\d+\.\d+|sidebar|thread/i);
  });
});

/** Seams: billingFor, eventFromMessage, readLedger. A provider whose plug-in manifest declares ownCredentials bills as plug-in. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appendLedger, readLedger } from "./ledger.js";
import { eventFromMessage } from "./message.js";
import { billingFor, type UsageEvent } from "./usage-log.js";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usage-billing-"));
  const plugin = path.join(tmp, "plugins", "acme");
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-plan"], ownCredentials: true } }));
  vi.stubEnv("WOLFPACK_PLUGINS_DIR", path.join(tmp, "plugins"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// claude-sonnet-4-5 lists at $3 per million input tokens.
const stored: UsageEvent = {
  ts: "2026-12-01T00:00:00Z",
  wolf: "w",
  source: "engine",
  use: "main",
  provider: "acme-plan",
  billing: "acme-plan",
  model: "claude-sonnet-4-5",
  input: 1_000_000,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costSource: "unknown",
};

function readBack(name: string, event: UsageEvent): UsageEvent | undefined {
  const dir = path.join(tmp, name);
  appendLedger(dir, [event]);
  return readLedger(dir)[0];
}

describe("billing of a plug-in that brings its own credentials", () => {
  it("records a new call as plug-in, priced from the catalog", () => {
    const e = eventFromMessage(
      { role: "assistant", provider: "acme-plan", model: "claude-sonnet-4-5", timestamp: 0, usage: { input: 1_000_000 } },
      { wolf: "w", source: "pi", use: "main" },
    );
    expect(e).toMatchObject({ billing: "subscription", costSource: "notional", costUsd: 3 });
  });

  it("marks a reported cost as an estimate", () => {
    const e = eventFromMessage(
      { role: "assistant", provider: "acme-plan", model: "claude-sonnet-4-5", timestamp: 0, usage: { input: 1, cost: { total: 0.25 } } },
      { wolf: "w", source: "pi", use: "main" },
    );
    expect(e).toMatchObject({ billing: "subscription", costSource: "notional", costUsd: 0.25 });
  });

  it("reads a stored row without a cost as a priced plug-in call", () => {
    expect(readBack("unpriced", stored)).toMatchObject({ billing: "subscription", costSource: "notional", costUsd: 3 });
  });

  it("reads a stored row with a cost as plug-in, keeping the cost", () => {
    expect(readBack("priced", { ...stored, costUsd: 0.5, costSource: "reported" })).toMatchObject({
      billing: "subscription",
      costSource: "notional",
      costUsd: 0.5,
    });
  });

  it("reads an API-key provider's stored row as API spend", () => {
    expect(billingFor("openai")).toBe("api");
    expect(readBack("openai", { ...stored, provider: "openai", billing: "openai", costUsd: 2, costSource: "reported" })).toMatchObject({
      billing: "api",
      costSource: "reported",
      costUsd: 2,
    });
  });

  it("leaves an unknown provider as itself, unpriced", () => {
    const e = readBack("unknown", { ...stored, provider: "mystery", billing: "mystery" });
    expect(e).toMatchObject({ billing: "mystery", costSource: "unknown" });
    expect(e?.costUsd).toBeUndefined();
  });
});

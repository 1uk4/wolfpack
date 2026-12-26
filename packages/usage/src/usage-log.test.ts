import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendUsageEvent, readUsageLog, type UsageEvent } from "./usage-log.js";

const dens: string[] = [];
afterEach(() => {
  for (const d of dens.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const mkDen = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "usage-log-"));
  dens.push(d);
  return d;
};
const base: UsageEvent = {
  ts: "2026-11-19T10:00:00.000Z",
  wolf: "alpha",
  source: "engine",
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input: 1,
  output: 2,
  cacheRead: 3,
  cacheWrite: 4,
  costSource: "unknown",
};
const writeRaw = (den: string, rows: object[]): void => {
  fs.mkdirSync(path.join(den, "usage"), { recursive: true });
  fs.writeFileSync(path.join(den, "usage", "2026-11.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
};

describe("usage event fields", () => {
  it("reads an old row, with none of the new fields, exactly as written", () => {
    const den = mkDen();
    writeRaw(den, [base]);
    expect(readUsageLog(den)).toEqual([base]);
  });

  it("round-trips machine, workspace, item, thread, step and priceTable", () => {
    const den = mkDen();
    const stamped: UsageEvent = {
      ...base,
      machine: "ranger",
      workspace: "demo",
      item: "work-demo-abc1234",
      thread: "t-1",
      step: "chat",
      priceTable: "2026-11-01",
    };
    appendUsageEvent(den, stamped);
    expect(readUsageLog(den)).toEqual([stamped]);
  });

  it("drops an unknown step but keeps the row and its other fields", () => {
    const den = mkDen();
    writeRaw(den, [{ ...base, machine: "ranger", step: "poke" }]);
    expect(readUsageLog(den)).toEqual([{ ...base, machine: "ranger" }]);
  });
});

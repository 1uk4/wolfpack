import { describe, expect, it } from "vitest";
import type { LimitReading } from "@wolfpack/protocol";
import { mergeLimits } from "./limits-merge.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const limit = (id: string, usedPercent: number, resetsAt = "2026-12-02T00:00:00Z") => ({
  id,
  label: id,
  usedPercent,
  startsAt: "2026-12-01T00:00:00Z",
  resetsAt,
});
const reading = (over: Partial<LimitReading> = {}): LimitReading => ({
  provider: "acme",
  providerLabel: "Acme",
  account: "a1",
  plan: "Pro",
  status: "ok",
  readAt: "2026-12-01T11:00:00Z",
  limits: [limit("week", 10)],
  ...over,
});
const off = (over: Partial<LimitReading> = {}) => reading({ status: "unavailable", account: undefined, plan: null, limits: [], ...over });
const merge = (readings: LimitReading[]) => mergeLimits(readings, (provider, account) => `${provider}:${account ?? "-"}`, NOW);

describe("mergeLimits", () => {
  it("joins one account's readings, taking the newest ok value per limit id", () => {
    const older = reading({ readAt: "2026-12-01T10:00:00Z", limits: [limit("week", 10), limit("session", 5)] });
    const newer = reading({ readAt: "2026-12-01T11:30:00Z", plan: "Max", limits: [limit("week", 40)] });
    for (const input of [
      [older, newer],
      [newer, older],
    ]) {
      expect(merge(input)).toEqual([
        {
          key: "acme:a1",
          provider: "acme",
          providerLabel: "Acme",
          plan: "Max",
          status: "ok",
          readAt: "2026-12-01T11:30:00Z",
          limits: [limit("week", 40), limit("session", 5)],
        },
      ]);
    }
  });

  it("keeps two accounts, and a reading with no account, apart", () => {
    const out = merge([reading(), reading({ account: "a2" }), reading({ account: undefined })]);
    expect(out.map((e) => e.key)).toEqual(["acme:-", "acme:a1", "acme:a2"]);
  });

  it("shows no Not available beside a good reading of the same provider", () => {
    expect(merge([reading(), off()]).map((e) => e.status)).toEqual(["ok"]);
  });

  it("gives one unavailable entry, with no limits, for a provider with only unavailable or stale readings", () => {
    const stale = reading({ readAt: "2026-12-01T08:59:00Z" });
    expect(merge([stale, off({ readAt: "2026-12-01T11:00:00Z" }), off({ readAt: "2026-12-01T10:00:00Z" })])).toEqual([
      { key: "acme:-", provider: "acme", providerLabel: "Acme", plan: null, status: "unavailable", readAt: "2026-12-01T11:00:00Z", limits: [] },
    ]);
  });

  it("blanks a limit whose reset time has passed", () => {
    const passed = "2026-12-01T11:59:00Z";
    const [entry] = merge([reading({ limits: [limit("session", 90, passed), { ...limit("week", 0, passed), usedPercent: null }] })]);
    expect(entry!.limits).toEqual([
      { id: "session", label: "session", usedPercent: null, startsAt: null, resetsAt: null, justReset: true, resetAt: passed },
      { id: "week", label: "week", usedPercent: null, startsAt: null, resetsAt: null },
    ]);
  });

  it("forgets a reading older than 7 days", () => {
    expect(merge([off({ readAt: "2026-11-24T11:59:00Z" })])).toEqual([]);
    expect(merge([reading({ readAt: "2026-11-24T12:01:00Z" })]).map((e) => e.status)).toEqual(["unavailable"]);
  });

  it("is empty with no readings", () => {
    expect(merge([])).toEqual([]);
  });
});

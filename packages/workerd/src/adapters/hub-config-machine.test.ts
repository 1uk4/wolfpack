import { describe, expect, it } from "vitest";
import { PackPriceTableSchema } from "@wolfpack/protocol";
import { parsePriceTable } from "@wolfpack/usage";
import { withHubEnv, withMachineId, withOwnerTimezone, withUsagePrices } from "./hub-config.js";

describe("withHubEnv", () => {
  const hub = { hubUrl: "https://hub.test", token: "worker-token" };
  it("in hub-KB mode gives each wolf the hub URL and token for the KB and the Work API", () => {
    expect(withHubEnv({ WOLFPACK_HUB_KB: "1" }, hub)).toEqual({
      WOLFPACK_HUB_KB: "1",
      WOLFPACK_HUB_URL: "https://hub.test",
      WOLFPACK_HUB_TOKEN: "worker-token",
      WORK_ENDPOINT: "https://hub.test",
      WORK_TOKEN: "worker-token",
    });
  });
  it("keeps a value already set, key by key", () => {
    const out = withHubEnv({ WOLFPACK_HUB_KB: "1", WORK_TOKEN: "own" }, hub);
    expect(out.WORK_TOKEN).toBe("own");
    expect(out.WOLFPACK_HUB_TOKEN).toBe("worker-token");
  });
  it("outside hub-KB mode, or without a hub, changes nothing", () => {
    expect(withHubEnv({ A: "1" }, hub)).toEqual({ A: "1" });
    expect(withHubEnv({ WOLFPACK_HUB_KB: "1" }, undefined)).toEqual({ WOLFPACK_HUB_KB: "1" });
  });
});

describe("withMachineId", () => {
  it("passes the hub host id as WOLFPACK_MACHINE_ID, keeps an explicit one, and adds nothing when unpaired", () => {
    expect(withMachineId({ A: "1" }, { hostId: "mac-1" })).toEqual({ A: "1", WOLFPACK_MACHINE_ID: "mac-1" });
    expect(withMachineId({ WOLFPACK_MACHINE_ID: "mine" }, { hostId: "mac-1" }).WOLFPACK_MACHINE_ID).toBe("mine");
    expect(withMachineId({ A: "1" }, undefined)).toEqual({ A: "1" });
  });
});

describe("withUsagePrices", () => {
  const prices = { version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } };

  it("hands the pack's usage.prices to wolfd as JSON in WOLFPACK_USAGE_PRICES; no prices in the pack, or no pack, adds nothing", () => {
    expect(JSON.parse(withUsagePrices({ A: "1" }, { usage: { prices } }).WOLFPACK_USAGE_PRICES!)).toEqual(prices);
    expect(withUsagePrices({ A: "1" }, { usage: {} })).toEqual({ A: "1" });
    expect(withUsagePrices({ A: "1" }, undefined)).toEqual({ A: "1" });
  });

  it("the pack schema and the usage package accept and reject the same price tables", () => {
    const tables = [
      prices,
      { version: "", models: {} },
      { version: "v", models: { m: { input: -1, output: 0, cacheRead: 0, cacheWrite: 0 } } },
      { version: "v", models: { m: { input: 1, output: 0, cacheRead: 0 } } },
      { version: "v", models: {}, extra: 1 },
    ];
    for (const t of tables) {
      const usageOk = (() => {
        try {
          parsePriceTable(t);
          return true;
        } catch {
          return false;
        }
      })();
      expect(PackPriceTableSchema.safeParse(t).success).toBe(usageOk);
    }
  });
});

describe("withOwnerTimezone", () => {
  it("passes the pack's timezone to wolfd unless one is set already", () => {
    expect(withOwnerTimezone({}, { timezone: "Europe/Berlin" })).toEqual({ WOLFPACK_OWNER_TIMEZONE: "Europe/Berlin" });
    expect(withOwnerTimezone({ WOLFPACK_OWNER_TIMEZONE: "UTC" }, { timezone: "Europe/Berlin" }).WOLFPACK_OWNER_TIMEZONE).toBe("UTC");
    expect(withOwnerTimezone({}, {})).toEqual({});
  });
});

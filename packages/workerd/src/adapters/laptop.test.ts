import { describe, expect, it } from "vitest";
import { detectLaptop, type LaptopFs } from "./laptop.js";

const fsOf = (files: Record<string, string>, dirs: Record<string, string[]> = {}): LaptopFs => ({
  readFile: (p) => {
    if (p in files) return files[p]!;
    throw new Error("ENOENT");
  },
  readDir: (p) => {
    if (p in dirs) return dirs[p]!;
    throw new Error("ENOENT");
  },
});
const PS = "/sys/class/power_supply";
const CH = "/sys/class/dmi/id/chassis_type";

describe("detectLaptop", () => {
  it("is a laptop on macOS without reading /sys", () => {
    expect(detectLaptop({ platform: "darwin", fs: fsOf({}) })).toBe(true);
  });
  it("is a laptop on Linux with a Battery power supply", () => {
    const fs = fsOf({ [`${PS}/AC/type`]: "Mains\n", [`${PS}/BAT0/type`]: "Battery\n" }, { [PS]: ["AC", "BAT0"] });
    expect(detectLaptop({ platform: "linux", fs })).toBe(true);
  });
  it("is not a laptop on Linux when the only battery is a peripheral's (scope Device)", () => {
    const fs = fsOf({ [`${PS}/hidpp_battery_0/type`]: "Battery\n", [`${PS}/hidpp_battery_0/scope`]: "Device\n", [CH]: "3\n" }, { [PS]: ["hidpp_battery_0"] });
    expect(detectLaptop({ platform: "linux", fs })).toBe(false);
  });
  it("is a laptop on Linux with a portable chassis type and no battery", () => {
    const fs = fsOf({ [CH]: "10\n" }, { [PS]: [] });
    expect(detectLaptop({ platform: "linux", fs })).toBe(true);
  });
  it("is not a laptop on Linux with only mains and a server chassis", () => {
    const fs = fsOf({ [`${PS}/AC/type`]: "Mains\n", [CH]: "17\n" }, { [PS]: ["AC"] });
    expect(detectLaptop({ platform: "linux", fs })).toBe(false);
  });
  it("is not a laptop on Linux when /sys is unreadable", () => {
    expect(detectLaptop({ platform: "linux", fs: fsOf({}) })).toBe(false);
  });
});

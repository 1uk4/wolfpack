import { describe, expect, it } from "vitest";
import { withMachineId } from "./hub-config.js";

describe("withMachineId", () => {
  it("passes the hub host id as WOLFPACK_MACHINE_ID, keeps an explicit one, and adds nothing when unpaired", () => {
    expect(withMachineId({ A: "1" }, { hostId: "mac-1" })).toEqual({ A: "1", WOLFPACK_MACHINE_ID: "mac-1" });
    expect(withMachineId({ WOLFPACK_MACHINE_ID: "mine" }, { hostId: "mac-1" }).WOLFPACK_MACHINE_ID).toBe("mine");
    expect(withMachineId({ A: "1" }, undefined)).toEqual({ A: "1" });
  });
});

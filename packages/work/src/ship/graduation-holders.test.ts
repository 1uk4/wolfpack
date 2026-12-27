import { describe, expect, it } from "vitest";
import { graduationHolders } from "./graduation-holders.js";

const wolves = [{ name: "alpha", host: "h1" }, { name: "beta", host: "h2" }, { name: "lost" }];

describe("graduationHolders", () => {
  it("names the assignee wolf's machine only", () => {
    expect(graduationHolders("alpha", "owner", wolves)).toEqual([{ wolf: "alpha", host: "h1" }]);
  });
  it("names no machine for an owner-assigned, unassigned or hostless item", () => {
    expect(graduationHolders("owner", "owner", wolves)).toEqual([]);
    expect(graduationHolders(undefined, "owner", wolves)).toEqual([]);
    expect(graduationHolders("lost", "owner", wolves)).toEqual([]);
  });
});

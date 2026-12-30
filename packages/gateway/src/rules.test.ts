import { describe, expect, it } from "vitest";
import { decide } from "./rules.js";

const allow = { allow: true, definitionHash: "h1" };
const ask = { tool: "read", rule: allow, blocked: [] as string[], currentHash: "h1" };

describe("decide", () => {
  it("allows a tool switched on whose definition is unchanged", () => {
    expect(decide(ask)).toEqual({ allowed: true });
  });
  it("is off without a rule or with a rule that is not an allow", () => {
    expect(decide({ ...ask, rule: undefined })).toEqual({ allowed: false, reason: "off" });
    expect(decide({ ...ask, rule: { ...allow, allow: false } })).toEqual({ allowed: false, reason: "off" });
  });
  it("lets a pack block beat an allow", () => {
    expect(decide({ ...ask, blocked: ["read"] })).toEqual({ allowed: false, reason: "blocked" });
  });
  it("refuses a changed or vanished definition", () => {
    expect(decide({ ...ask, currentHash: "h2" })).toEqual({ allowed: false, reason: "changed" });
    expect(decide({ ...ask, currentHash: undefined })).toEqual({ allowed: false, reason: "missing" });
  });
});

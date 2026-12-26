import { describe, expect, it } from "vitest";
import { readDirective, resolveDirective } from "./body-directives.js";

describe("readDirective", () => {
  it("reads the value of a key line, key case-insensitive, trimmed", () => {
    expect(readDirective("# Plan\n\n  Branch-Base:  release/1.2  \nmore", "branch-base")).toBe("release/1.2");
  });
  it("ignores a line inside a fenced block", () => {
    expect(readDirective("```\nbranch-base: alpha\n```\ntext", "branch-base")).toBeUndefined();
  });
  it("takes the first when repeated", () => {
    expect(readDirective("branch-base: alpha\nbranch-base: ranger", "branch-base")).toBe("alpha");
  });
  it("treats an empty value as absent", () => {
    expect(readDirective("branch-base:   \n", "branch-base")).toBeUndefined();
  });
});

describe("resolveDirective", () => {
  it("prefers the feature, falls back to the parent", () => {
    expect(resolveDirective("branch-base: howler", "branch-base: acme", "branch-base")).toBe("howler");
    expect(resolveDirective("no directive", "branch-base: acme", "branch-base")).toBe("acme");
    expect(resolveDirective(undefined, undefined, "branch-base")).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { resolveKbDomainsRoot } from "./kb-domains-root.js";

describe("resolveKbDomainsRoot", () => {
  it("reads <KB_BASE>/domains, and defaults to the home mirror when KB_BASE is unset or empty", () => {
    expect(resolveKbDomainsRoot({ KB_BASE: "/m/kb-mirror" }, "/h", "/f")).toBe("/m/kb-mirror/domains");
    expect(resolveKbDomainsRoot({}, "/h", "/f")).toBe("/h/.wolfpack/workerd/kb-mirror/domains");
    expect(resolveKbDomainsRoot({ KB_BASE: "" }, undefined, "/f")).toBe("/f/.wolfpack/workerd/kb-mirror/domains");
  });
});

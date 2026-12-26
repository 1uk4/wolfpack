import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { kbMirrorStatus, resolveKbDomainsRoot } from "./kb-domains-root.js";

describe("resolveKbDomainsRoot", () => {
  it("reads <KB_BASE>/domains, and defaults to the home mirror when KB_BASE is unset or empty", () => {
    expect(resolveKbDomainsRoot({ KB_BASE: "/m/kb-mirror" }, "/h", "/f")).toBe("/m/kb-mirror/domains");
    expect(resolveKbDomainsRoot({}, "/h", "/f")).toBe("/h/.wolfpack/workerd/kb-mirror/domains");
    expect(resolveKbDomainsRoot({ KB_BASE: "" }, undefined, "/f")).toBe("/f/.wolfpack/workerd/kb-mirror/domains");
  });
});

describe("kbMirrorStatus", () => {
  it("counts domains, and reports 0 for a missing or empty root", () => {
    const root = mkdtempSync(join(tmpdir(), "kbs-"));
    expect(kbMirrorStatus(root)).toEqual({ root, domains: 0 });
    expect(kbMirrorStatus(join(root, "nope")).domains).toBe(0);
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, ".hidden"));
    expect(kbMirrorStatus(root)).toEqual({ root, domains: 1 });
  });
});

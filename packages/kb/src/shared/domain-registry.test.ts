import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readDeclaredDomains } from "../librarian/produce/domains.js";
import { formatDomainChoices, listSubscribedDomains, readDomainRegistry, resolveDomainsFile } from "@wolfpack/kb-core/domain-registry";

/** `<kbBase>/workspaces.json` as KbSync writes it. */
function ws(base: string, workspaces: object[]): void {
  writeFileSync(join(base, "workspaces.json"), JSON.stringify({ generatedAt: "2026-12-10T00:00:00.000Z", workspaces }));
}

function kb(): string {
  const base = mkdtempSync(join(tmpdir(), "kb-dom-"));
  for (const d of ["alpha", "beta", "_hidden"]) mkdirSync(join(base, "domains", d), { recursive: true });
  ws(base, [{ name: "alpha", label: "Alpha", description: "The A one" }]);
  return base;
}

describe("listSubscribedDomains", () => {
  it("lists mirrored domain folders with registry labels", () => {
    expect(listSubscribedDomains(kb(), {})).toEqual([
      { name: "alpha", label: "Alpha", description: "The A one" },
      { name: "beta" },
    ]);
  });
  it("WOLF_DOMAINS wins over folders", () => {
    const got = listSubscribedDomains(kb(), { WOLF_DOMAINS: "beta, gamma" });
    expect(got.map((d) => d.name)).toEqual(["beta", "gamma"]);
  });
  it("is empty with nothing configured", () => {
    expect(listSubscribedDomains(undefined, {})).toEqual([]);
    expect(formatDomainChoices([])).toBe("one of your subscribed domains");
  });
  it("formats choices", () => {
    expect(formatDomainChoices([{ name: "a" }, { name: "b" }])).toBe("a | b");
  });
});

describe("readDomainRegistry", () => {
  it("passes an optional color through, only when set", () => {
    const base = mkdtempSync(join(tmpdir(), "kb-dom-"));
    ws(base, [{ name: "a", label: "A", color: "#123456" }, { name: "b", label: "B" }]);
    const r = readDomainRegistry(base);
    expect(r.a.color).toBe("#123456");
    expect("color" in r.b).toBe(false);
  });
  it("reads <kbBase>/workspaces.json and never a leftover domains.yaml", () => {
    const base = kb();
    writeFileSync(join(base, "domains.yaml"), "domains:\n  gamma:\n    label: Gamma\n");
    expect(resolveDomainsFile(base)).toBe(join(base, "workspaces.json"));
    expect(Object.keys(readDomainRegistry(base))).toEqual(["alpha"]);
  });
  it("is null/empty without the file, and empty for a corrupt one", () => {
    const base = mkdtempSync(join(tmpdir(), "kb-none-"));
    writeFileSync(join(base, "domains.yaml"), "domains:\n  gamma: {}\n");
    expect(resolveDomainsFile(base)).toBeNull();
    expect(readDomainRegistry(base)).toEqual({});
    writeFileSync(join(base, "workspaces.json"), "{not json");
    expect(readDomainRegistry(base)).toEqual({});
  });
});

describe("sweep gate (readDeclaredDomains)", () => {
  const roots = (base: string) => ({ kbBase: base, opsRoot: join(base, "ops"), denLocal: join(base, "den") });
  it("reads the names in <kbBase>/workspaces.json", () => {
    expect([...readDeclaredDomains(roots(kb()))!]).toEqual(["alpha"]);
  });
  it("is null (no declared set) without a usable workspaces.json; a leftover domains.yaml does not count", () => {
    const base = mkdtempSync(join(tmpdir(), "kb-mirror-"));
    writeFileSync(join(base, "domains.yaml"), "domains:\n  gamma: {}\n");
    expect(readDeclaredDomains(roots(base))).toBeNull();
    writeFileSync(join(base, "workspaces.json"), JSON.stringify({ workspaces: "nope" }));
    expect(readDeclaredDomains(roots(base))).toBeNull();
  });
});

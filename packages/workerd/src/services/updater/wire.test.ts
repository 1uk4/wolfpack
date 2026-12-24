import { describe, expect, it } from "vitest";
import { manifestOverride } from "./wire.js";

describe("manifestOverride (WOLFPACK_UPDATE_MANIFEST_URL)", () => {
  const of = (v: string | undefined, logs: string[] = []) => manifestOverride(v === undefined ? {} : { WOLFPACK_UPDATE_MANIFEST_URL: v }, (m) => logs.push(m));
  it("accepts a loopback url or https on github.com", () => {
    expect(of("http://127.0.0.1:8099/stable.json")).toBe("http://127.0.0.1:8099/stable.json");
    expect(of("http://localhost:1/m.json")).toBe("http://localhost:1/m.json");
    expect(of("https://github.com/o/r/releases/download/t/m.json")).toBe("https://github.com/o/r/releases/download/t/m.json");
    expect(of(undefined)).toBeUndefined();
  });
  it("ignores anything else and says so", () => {
    for (const bad of ["http://127.0.0.1.evil.com/m.json", "https://evil.example/m.json", "http://github.com/m.json", "ftp://127.0.0.1/m.json", "nonsense"]) {
      const logs: string[] = [];
      expect(of(bad, logs)).toBeUndefined();
      expect(logs.join()).toContain("ignoring WOLFPACK_UPDATE_MANIFEST_URL");
    }
  });
});

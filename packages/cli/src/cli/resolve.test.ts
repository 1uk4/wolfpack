import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveClient, type ResolveDeps } from "./resolve.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "wp-res-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const deps = (warnings: string[]): ResolveDeps => ({
  home,
  tokens: { env: {}, home, platform: "linux", exec: () => ({ status: 1, stdout: "" }) },
  warn: (m) => warnings.push(m),
});

describe("resolveClient", () => {
  it("warns when a token goes to a non-loopback http hub, and only then", () => {
    const w: string[] = [];
    resolveClient({ hub: "http://hub.example.test:3142", token: "t" }, deps(w));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/plain http/);
    resolveClient({ hub: "https://hub.example.test", token: "t" }, deps(w));
    resolveClient({ hub: "http://127.0.0.1:3142", token: "t" }, deps(w));
    resolveClient({ hub: "http://hub.example.test", token: undefined }, deps(w));
    expect(w).toHaveLength(1);
  });
});

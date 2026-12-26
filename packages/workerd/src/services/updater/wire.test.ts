import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ServiceAdapter } from "./adapters.js";
import { readStatus } from "./status.js";
import { createMachineUpdater, manifestOverride } from "./wire.js";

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

describe("createMachineUpdater with the override", () => {
  it("fetches the overridden manifest, logs it once, and still refuses a bundle whose sha256 differs", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(req.url ?? "");
      if (req.url === "/m.json")
        return void res.end(
          JSON.stringify({
            bundle: { version: "1.1.0", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/b.tar.gz`, sha256: "a".repeat(64) },
          }),
        );
      res.end("not the bytes the manifest promised");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const dir = mkdtempSync(path.join(tmpdir(), "wire-"));
    try {
      const root = path.join(dir, "root");
      mkdirSync(path.join(root, "wolfpack"), { recursive: true });
      writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ schema: 1, version: "1.0.0" }));
      const adapter: ServiceAdapter = {
        kind: "systemd-user",
        unitsFor: () => ["u"],
        restartCommands: () => [],
        isActive: async () => true,
        launchOutside: () => ({ cmd: "true", args: [] }),
        probe: { kind: "systemd-user" },
      };
      const logs: string[] = [];
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/m.json`;
      const u = createMachineUpdater({
        env: { WOLFPACK_HOME: root, WOLFPACK_UPDATE_MANIFEST_URL: url },
        subscriptionFile: path.join(dir, "none.json"),
        ownDir: path.join(root, "wolfpack"),
        adapter,
        log: (m) => logs.push(m),
      });
      u!.run({});
      await u!.done();
      expect(seen[0]).toBe("/m.json");
      expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "checksum" });
      expect(logs.filter((l) => l.includes("manifest override active"))).toHaveLength(1);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

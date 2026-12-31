// wolfpack-test: no-cache
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const UNITS = ["update/units/wolfd@.service", "release/wolfd.service", "proofs/wolves/wolfd@.service"];
const familiesOf = (unit: string) => /^RestrictAddressFamilies=(.+)$/m.exec(readFileSync(file(`../../../deploy/${unit}`), "utf8"))?.[1] ?? "";
const family = (address: string) => (isIP(address) === 4 ? "ipv4" : "ipv6");

async function runRestricted(families: string, args: string[]) {
  const node = [process.execPath, "--experimental-transform-types", "--no-warnings", "--import", file("./__fixtures__/source-loader.mjs")];
  const argv = ["-I", file("./__fixtures__/restrict-families.py"), families, ...node, file("./__fixtures__/restricted-child.ts"), ...args];
  const { stdout } = await promisify(execFile)("python3", argv, { timeout: 25_000 });
  return JSON.parse(stdout) as { interfacesReadable: boolean; answer: string; own: string[]; seen: string[] };
}

describe("a guarded request under the shipped units' address families (Linux only)", () => {
  it.runIf(process.platform === "linux")("reaches the service and still refuses every address of this machine", async () => {
    const [families = "", ...others] = UNITS.map(familiesOf);
    expect(families).toContain("AF_INET");
    for (const other of others) expect(other).toBe(families);

    const own = Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address));
    const server = http.createServer((_, response) => response.end("hello"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const found = await runRestricted(families, [String((server.address() as { port: number }).port), ...own]);
      expect(found.interfacesReadable).toBe(families.includes("AF_NETLINK"));
      expect(found.answer).toBe("hello");
      for (const refusal of found.own) expect(refusal).toMatch(/belongs to this machine|is never allowed/);
      const seen = new BlockList();
      for (const address of found.seen) seen.addAddress(address, family(address));
      expect(own.filter((address) => !seen.check(address, family(address)))).toEqual([]);
    } finally {
      server.close();
    }
  });
});

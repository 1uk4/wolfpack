// wolfpack-test: no-cache
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Folder rank, top layer first. A file may import only its own folder or a folder of higher rank number (lower layer). */
const RANK: Record<string, number> = { core: 0, router: 1, services: 2, ports: 3, adapters: 4 };

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

it("workerd source imports down the layers only: core, router, services, ports, adapters", () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const bad: string[] = [];
  for (const file of walk(src)) {
    if (!file.endsWith(".ts") || /\.test\.ts$/.test(file)) continue;
    const from = relative(src, file).split("/")[0]!;
    if (!(from in RANK)) continue; // bin/ and testing/ are exempt
    for (const m of readFileSync(file, "utf8").matchAll(/(?:\bfrom|\bimport\(?)\s*["']\.\.\/([a-z]+)\//g)) {
      const to = m[1]!;
      if (!(to in RANK) || to === from) continue;
      // ports are interfaces only: they import nothing from another folder; adapters implement them, so adapters may import ports.
      const ok = from === "ports" ? false : from === "adapters" ? to === "ports" : RANK[to]! > RANK[from]!;
      if (!ok) bad.push(`${relative(src, file)} -> ${to}`);
    }
  }
  expect(bad).toEqual([]);
});

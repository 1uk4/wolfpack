/** Boundary: the focus store is the only writer of thread focus. No other non-test source may name the raw focus-file write functions. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const ALLOWED = new Set(["packages/memory/src/den/focus-file.ts", "packages/memory/src/den/focus-store.ts"]);
const RAW_WRITE = /\b(writeFocus|writeFocusOfConversation|unfocusCompleted|unfocusOnGraduation)\b/;

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
}

describe("focus write boundary", () => {
  it("only the focus store and focus-file touch the raw focus write functions", () => {
    const files: string[] = [];
    for (const pkg of readdirSync(join(root, "packages"))) walk(join(root, "packages", pkg, "src"), files);
    for (const ext of readdirSync(join(root, "extensions"))) { const d = join(root, "extensions", ext); if (statSync(d).isDirectory()) walk(d, files); }
    const offenders = files
      .map((f) => relative(root, f))
      .filter((f) => !ALLOWED.has(f))
      .filter((f) => RAW_WRITE.test(readFileSync(join(root, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});

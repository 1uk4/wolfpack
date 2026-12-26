/** A SKILL.md that is not a regular file is never opened: reading a FIFO would block wolfd's event loop. */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectiveSkills, readRegularFile } from "./context.js";
import { invokedSkills } from "./skill-command.js";

// Set to the path whose by-name check must still see the regular file that was there before it was swapped.
const swapped = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    statSync: (path: string, ...rest: []) => (path === swapped.path ? ({ isFile: () => true, size: 5 } as Stats) : fs.statSync(path, ...rest)),
  };
});

let den: string | undefined;
let writer: ChildProcess | undefined;
afterEach(() => {
  writer?.kill("SIGKILL");
  swapped.path = "";
  if (den) rmSync(den, { recursive: true, force: true });
});

describe("a FIFO as SKILL.md", () => {
  it("is neither listed nor read", () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-skillfifo-"));
    mkdirSync(join(den, "skills", "pipe"), { recursive: true });
    const fifo = join(den, "skills", "pipe", "SKILL.md");
    execFileSync("mkfifo", [fifo]);
    // Feeds whoever opens the FIFO, so a regression fails the assertions instead of hanging the run.
    writer = spawn("sh", ["-c", 'while :; do printf PIPED > "$0"; sleep 0.2; done', fifo], { stdio: "ignore" });
    expect(effectiveSkills(den)).toEqual([]);
    const block = invokedSkills(den, ["/pipe"]);
    expect(block).toContain("Skill /pipe could not be loaded");
    expect(block).not.toContain("PIPED");
  });

  it("is not read when it took a regular file's place after a check by name", () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-skillfifo-"));
    const fifo = join(den, "SKILL.md");
    execFileSync("mkfifo", [fifo]);
    writer = spawn("sh", ["-c", 'while :; do printf PIPED > "$0"; sleep 0.2; done', fifo], { stdio: "ignore" });
    swapped.path = fifo;
    expect(statSync(fifo).isFile()).toBe(true);
    expect(() => readRegularFile(fifo)).toThrow("is not a regular file");
  });
});

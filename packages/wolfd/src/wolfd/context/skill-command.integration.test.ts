/** A SKILL.md that is not a regular file is never opened: reading a FIFO would block wolfd's event loop. */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { effectiveSkills } from "./context.js";
import { invokedSkills } from "./skill-command.js";

let den: string | undefined;
let writer: ChildProcess | undefined;
afterEach(() => {
  writer?.kill("SIGKILL");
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
});

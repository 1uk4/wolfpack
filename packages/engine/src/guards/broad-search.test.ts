import { describe, expect, it } from "vitest";
import { checkBroadSearch } from "./command-guard.js";

describe("checkBroadSearch (work-wolfpack-mtoN31X)", () => {
  it.each([
    "find / -name kb-replay-nerve.html -path '*frames*' 2>/dev/null | head",
    "find ~ -name '*.md'",
    "find $HOME -type f",
    "ls && find /Users/someone -name x",
    "grep -rl \"note-6af62e49\" /Users/someone 2>/dev/null | head -3",
    "grep -r foo ~",
  ])("refuses %s and points to reading.md", (cmd) => {
    expect(checkBroadSearch(cmd)).toMatch(/reading\.md/);
  });

  it.each([
    "find . -name '*.ts'",
    "find /tmp/x -name a",
    "find ~/projects/app/packages -name a",
    "grep -rn foo packages/engine/src",
    "grep foo /etc/hosts",
    "echo find / is slow",
  ])("allows %s", (cmd) => {
    expect(checkBroadSearch(cmd)).toBeNull();
  });
});

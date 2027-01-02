import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordCommandsIn, recordEnv } from "./command-record.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(command: string, extra: Record<string, string> = {}, den = "den") {
  const home = mkdtempSync(join(tmpdir(), "command-record-"));
  dirs.push(home);
  writeFileSync(join(home, ".benv"), "export FROM_BENV=${FROM_BENV-}x\n");
  const records = join(home, den);
  mkdirSync(records, { recursive: true });
  recordCommandsIn(records);
  const env: Record<string, string | undefined> = { HOME: home, PATH: "/usr/bin:/bin", BASH_ENV: "$HOME/.benv", WOLFPACK_CMD: "ab", ...extra };
  recordEnv(env, "ab");
  const out = execFileSync("/bin/bash", ["-c", command], { env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { out: out.trim(), record: () => readFileSync(join(records, "ab"), "utf8") };
}

describe("recording a command's shell", () => {
  it("still sources the user's BASH_ENV, expanded as bash does, also in nested shells", () => {
    expect(run(`echo "$FROM_BENV"; /bin/bash -c 'echo "$FROM_BENV"'`).out).toBe("x\nxx");
  });

  it("works in a shell that inherits nounset", () => {
    const r = run(`echo "$FROM_BENV"`, { SHELLOPTS: "nounset" });
    expect(r.out).toBe("x");
    expect(r.record()).toContain(" ab ");
  });

  it("records under a den path containing $", () => {
    expect(run("true", {}, "den-$HOME-`x`").record()).toContain(" ab ");
  });

  it("notes a kept process only where the command sets the mark", () => {
    expect(run("true # WOLFPACK_KEEP is documented").record()).toContain(" ab - ");
    expect(run("true # WOLFPACK_KEEP_TREE=$$").record()).toContain(" ab keep ");
  });
});

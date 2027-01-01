import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { LAUNCHER_TEXT } from "./layout.js";

describe("the launcher of the confirm program", () => {
  it("passes the arguments on untouched, with only TERM and a fixed PATH in the environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "wfh-launcher-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const program = join(dir, "program.mjs");
    writeFileSync(program, "console.log(JSON.stringify({ argv: process.argv.slice(2), env: process.env }));");
    const launcher = join(dir, "confirm");
    const text = LAUNCHER_TEXT.replace("/usr/local/lib/wolfpack-helper/node", process.execPath).replace("/usr/local/lib/wolfpack-helper/confirm.mjs", program);
    writeFileSync(launcher, text, { mode: 0o755 });
    const args = ["disconnect", "a b", 'it\'s "x"', "-e", "--inspect", "$HOME *", ""];
    const env = { TERM: "vt100", NODE_OPTIONS: "--title=injected", HOME: "/tmp", PATH: dir };
    const out = JSON.parse(execFileSync(launcher, args, { env, encoding: "utf8" })) as { argv: string[]; env: Record<string, string> };
    expect(out.argv).toEqual(args);
    expect(out.env).toEqual({ TERM: "vt100", PATH: "/usr/sbin:/usr/bin:/sbin:/bin" });
  });
});

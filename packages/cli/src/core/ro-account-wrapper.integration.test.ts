// wolfpack-test: no-cache
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { roWrapperScript } from "./ro-account.js";

// Runs the generated forced command with sh; the commands it may call are stubs on PATH that log their exact args.
let dir = "";
let calls = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ro-wrap-"));
  calls = join(dir, "calls.log");
  for (const name of ["systemctl", "journalctl", "cat", "uptime", "df", "free", "ps"]) {
    const extra = name === "ps" ? "printf 'hubd node\\nroot sshd\\nwolf-lu node\\n'\n" : "";
    writeFileSync(
      join(dir, name),
      `#!/bin/sh\nprintf '%s' ${name} >> "$CALLS"\nfor a in "$@"; do printf '|%s' "$a" >> "$CALLS"; done\necho >> "$CALLS"\n${extra}`,
    );
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, "wrapper.sh"), roWrapperScript(`${dir}:/usr/bin:/bin`));
});

function run(cmd: string) {
  rmSync(calls, { force: true });
  const r = spawnSync("/bin/sh", [join(dir, "wrapper.sh")], { env: { SSH_ORIGINAL_COMMAND: cmd, CALLS: calls }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

describe("wolfpack-ro forced command", () => {
  it("logs runs journalctl with fixed flags and the default or given line count", () => {
    expect(run("logs wolfd@lu").calls).toEqual(["journalctl|--no-pager|-u|wolfd@lu|-n|200"]);
    expect(run("logs hubd.service 5000").calls[0]).toBe("journalctl|--no-pager|-u|hubd.service|-n|5000");
  });
  it("status lists the wolfpack units and shows one matching unit", () => {
    expect(run("status").calls).toEqual(["systemctl|--no-pager|list-units|wolfd@*|workerd*|hubd*|wolfpack-*"]);
    expect(run("status workerd@lu.timer").calls[1]).toBe(
      "systemctl|--no-pager|show|-p|Id,ActiveState,SubState,MainPID,ExecMainStartTimestamp,NRestarts|workerd@lu.timer",
    );
  });
  it("versions reads only the hardcoded version files", () => {
    expect(run("versions").calls).toEqual([
      "cat|/var/lib/wolfpack-auto-update/status.json",
      "cat|/opt/wolfpack-hubd/current/VERSION",
      "cat|/opt/wolfpack-workerd-wolves/current/VERSION",
      "cat|/opt/wolfpack-console/current/VERSION",
    ]);
    expect(run("versions").calls).not.toContain("cat|/opt/wolfpack-workerd/current/VERSION");
  });
  it("health runs the fixed host commands and shows only wolfpack processes by command name", () => {
    const r = run("health");
    expect(r.calls).toEqual(["uptime", "df|-h", "free|-m", "ps|-eo|user:32=,comm="]);
    expect(r.out).toContain("hubd node");
    expect(r.out).toContain("wolf-lu node");
    expect(r.out).not.toContain("sshd");
  });
  it.each([
    "logs 'x; id'",
    "cat /etc/shadow",
    "logs ../x",
    "status $(id)",
    "logs `id`",
    "logs hubd 5001",
    "logs hubd -1",
    "logs hubd 5 6",
    "",
    "versions /etc/shadow",
    "logs -f",
    "logs --help",
    "logs 'wolf*'",
    "logs 'wolfd@*'",
    "status -a",
    "status --all",
    "logs hubd 0x10",
  ])("refuses %j with exit 2 and runs nothing", (cmd) => {
    const r = run(cmd);
    expect(r.code).toBe(2);
    expect(r.calls).toEqual([]);
  });
});

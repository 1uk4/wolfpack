// wolfpack-test: no-cache
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (...p: string[]) => readFileSync(path.resolve(import.meta.dirname, "../../../../..", "deploy", ...p), "utf8");

describe("root update deploy files", () => {
  it("the watchdog's wolfd socket path (/run/wolfd-<name>/serve.sock) is the one the wolfd@ unit creates", () => {
    const unit = read("update", "units", "wolfd@.service");
    expect(unit).toContain("RuntimeDirectory=wolfd-%i");
    expect(unit).toContain("--socket /run/wolfd-%i/serve.sock");
  });

  it("the bundle-path units run from the active-version link and the oneshot is serialised", () => {
    for (const f of ["hubd.service", "workerd-wolves.service", "wolfd@.service"]) {
      const u = read("update", "units", f);
      expect(u).toMatch(/^ExecStart=.*\/opt\/wolfpack\/wolfpack\//m);
      expect(u).not.toMatch(/^ExecStart=.*(opt\/wolfpack-|\/release\/)/m);
    }
    const oneshot = read("update", "wolfpack-update@.service");
    expect(oneshot).toMatch(/^ExecStart=\/usr\/bin\/flock -n /m);
    expect(oneshot).toContain("WORKERD_CONFIG_DIR=/var/lib/workerd-wolves");
  });
});

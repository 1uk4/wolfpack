// wolfpack-test: no-cache
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { V1ClientError } from "@wolfpack/client";
import { CliError, toExit } from "./errors.js";
import { UsageError } from "./parse.js";
import { makeStyle } from "./style.js";

describe("toExit", () => {
  it("maps error codes to the 07 §2 exit table", () => {
    expect(toExit(new V1ClientError("precondition_failed", "stale", undefined, undefined, 412)).exitCode).toBe(5);
    expect(toExit(new V1ClientError("version_mismatch", "old", undefined, undefined, 426))).toEqual({ code: "version_mismatch", message: "old", exitCode: 9 });
    expect(toExit(new V1ClientError("machine_offline", "down")).exitCode).toBe(8);
    expect(toExit(new V1ClientError("not_found", "nope")).exitCode).toBe(3);
    expect(toExit(new V1ClientError("unauthenticated", "who")).exitCode).toBe(4);
    expect(toExit(new CliError("not_ready", "later")).exitCode).toBe(6);
    expect(toExit(new CliError("gate_required", "approve")).exitCode).toBe(7);
  });
  it("sends unknown codes and plain errors to 1, usage errors to 2, CliError overrides", () => {
    expect(toExit(new V1ClientError("server_error", "boom")).exitCode).toBe(1);
    expect(toExit(new Error("kaput"))).toEqual({ code: "internal", message: "kaput", exitCode: 1 });
    expect(toExit(new UsageError("bad flag"))).toEqual({ code: "usage", message: "bad flag", exitCode: 2 });
    expect(toExit(new CliError("cancelled", "Cancelled", { exitCode: 130 })).exitCode).toBe(130);
    expect(toExit(new CliError("not_found", "x")).exitCode).toBe(3);
  });
});

describe("style", () => {
  it("emits no escape under NO_COLOR or a non-TTY stdout, colour otherwise", () => {
    expect(makeStyle({ NO_COLOR: "1" }, true).red("x")).toBe("x");
    expect(makeStyle({}, false).red("x")).toBe("x");
    expect(makeStyle({ NO_COLOR: "" }, true).red("x")).toBe("\x1b[31mx\x1b[0m");
  });
});

describe("exit layer", () => {
  it("only bin/ calls process.exit", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        const rel = relative(root, p);
        if (!rel.endsWith(".ts") || rel.endsWith(".test.ts") || rel.startsWith("bin/")) continue;
        if (readFileSync(p, "utf8").includes("process.exit(")) hits.push(rel);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});

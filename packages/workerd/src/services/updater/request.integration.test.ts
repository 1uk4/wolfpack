// wolfpack-test: no-cache
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { takeUpdateRequest } from "./request.js";

describe("takeUpdateRequest", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const mk = () => dirs[dirs.push(mkdtempSync(path.join(tmpdir(), "req-"))) - 1]!;
  const file = (d: string) => path.join(d, "update-request.json");

  it("reads a good request once and unlinks it; a replay finds none and gets the plain defaults", () => {
    const d = mk();
    writeFileSync(file(d), '{"channel":"main","force":true,"clearFailed":true}');
    expect(takeUpdateRequest(d)).toEqual({ ok: true, missing: false, request: { channel: "main", force: true, clearFailed: true } });
    expect(existsSync(file(d))).toBe(false);
    expect(takeUpdateRequest(d)).toEqual({ ok: true, missing: true, request: { channel: "stable", force: false, clearFailed: false } });
  });
  it("refuses a link, a FIFO (without blocking), an oversized file and a file of another owner, never echoing content", () => {
    const d = mk();
    writeFileSync(path.join(d, "real"), '{"channel":"main","force":true,"clearFailed":true}');
    symlinkSync(path.join(d, "real"), file(d));
    expect(takeUpdateRequest(d)).toMatchObject({ ok: false });
    rmSync(file(d));
    execFileSync("mkfifo", [file(d)]);
    expect(takeUpdateRequest(d)).toEqual({ ok: false, error: "the request is not a regular file" });
    writeFileSync(file(d), " ".repeat(1025));
    expect(takeUpdateRequest(d)).toEqual({ ok: false, error: "the request is too large" });
    writeFileSync(file(d), '{"channel":"main","force":true,"clearFailed":true}');
    expect(takeUpdateRequest(d, (process.getuid?.() ?? 0) + 1)).toEqual({ ok: false, error: "the request is not owned by the workerd user" });
  });
});

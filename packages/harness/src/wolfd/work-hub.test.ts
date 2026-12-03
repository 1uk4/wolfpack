import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { wolfToken } from "./work-hub.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("wolfToken", () => {
  it("reads the service credential first, then WORK_TOKEN, and is undefined with neither", () => {
    dir = mkdtempSync(join(tmpdir(), "wolf-token-"));
    writeFileSync(join(dir, "wolfpack-token"), "from-credential\n");
    expect(wolfToken({ CREDENTIALS_DIRECTORY: dir, WORK_TOKEN: "from-env" })).toBe("from-credential");
    expect(wolfToken({ CREDENTIALS_DIRECTORY: join(dir, "missing"), WORK_TOKEN: "from-env" })).toBe("from-env");
    expect(wolfToken({ WORK_TOKEN: "from-env" })).toBe("from-env");
    expect(wolfToken({})).toBeUndefined();
  });
});

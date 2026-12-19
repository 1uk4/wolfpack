import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { startWorkServerProcess } from "./work-server-process.js";

const entry = join(dirname(fileURLToPath(import.meta.url)), "fake-work-server-entry.mjs");
const env = (mode: string) => ({ ...process.env, FAKE_MODE: mode });

describe("startWorkServerProcess", () => {
  it("returns the url and token from the child's JSON line, and close ends the child", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "ws-")), "m");
    const h = await startWorkServerProcess("/tmp/x", { entry, env: { ...env("ok"), FAKE_MARKER: marker } });
    expect(h.url).toBe("http://127.0.0.1:1");
    expect(h.token).toBe("tok");
    expect(existsSync(marker)).toBe(false);
    await h.close();
    expect(readFileSync(marker, "utf8")).toBe("closed"); // the child saw stdin close and exited
    await h.close(); // idempotent
  });

  it("throws the child's error line", async () => {
    await expect(startWorkServerProcess("/tmp/x", { entry, env: env("error") })).rejects.toThrow(/WRITER_LOCKED.*already has a writer/);
  });

  it("times out when no line arrives, and stops the child", async () => {
    await expect(startWorkServerProcess("/tmp/x", { entry, env: env("hang"), startTimeoutMs: 300, closeGraceMs: 100 })).rejects.toThrow(/in time/);
  });
});

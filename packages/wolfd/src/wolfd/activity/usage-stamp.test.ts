/** wolfd stamps usage rows at the turn boundary: machine from the env, workspace, and the item bound at that moment. */
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createFocusStore } from "@wolfpack/memory";
import { convThreadsFile, createConvThreadMap, type UsageEvent } from "@wolfpack/usage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWolfStamper } from "./usage-stamp.js";

let den: string;
beforeEach(() => {
  den = fs.mkdtempSync(join(os.tmpdir(), "usage-stamp-den-"));
});
afterEach(() => fs.rmSync(den, { recursive: true, force: true }));

const row = (ts: string, session: string): UsageEvent => ({
  ts,
  wolf: "howler",
  source: "durable",
  session,
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  costSource: "unknown",
});
const bind = (cid: number, itemId: string) => createFocusStore(den).setForConversation(cid, { itemId, workspace: "wolfpack", since: "2026-12-01T09:00:00Z" });

describe("wolfd usage stamper", () => {
  it("stamps a turn's rows with the item bound at its boundary, even if the thread is rebound before the ingest", () => {
    let t = "2026-12-01T10:00:10Z";
    const s = createWolfStamper({ den, workspace: "/w/home", env: { WOLFPACK_MACHINE_ID: "mac-1" }, now: () => new Date(t) });
    bind(3, "work-wolfpack-AAAAAAA");
    s.turnEnd("3");
    bind(3, "work-wolfpack-BBBBBBB"); // rebound before the debounced ingest runs
    t = "2026-12-01T10:09:00Z";
    expect(s.registry.apply(row("2026-12-01T10:00:05Z", "conv-3"))).toMatchObject({ machine: "mac-1", workspace: "/w/home", item: "work-wolfpack-AAAAAAA" });
  });

  it("stamps new rows with the thread id and records the conversation -> thread pair for old rows", () => {
    const s = createWolfStamper({
      den,
      workspace: "/w/home",
      home: { wolf: "howler", cid: "1" },
      env: { WOLFPACK_MACHINE_ID: "mac-1" },
      now: () => new Date("2026-12-01T10:00:10Z"),
    });
    s.turnEnd("1");
    expect(s.registry.apply(row("2026-12-01T10:00:05Z", "conv-1")).thread).toBe("howler/home");
    expect(createConvThreadMap({ file: convThreadsFile(den) }).resolve("conv-1")).toBe("howler/home");
  });

  it("leaves the item off for an unbound thread", () => {
    const s = createWolfStamper({ den, workspace: "/w/home", env: { WOLFPACK_MACHINE_ID: "mac-1" }, now: () => new Date("2026-12-01T10:00:10Z") });
    s.turnEnd("4");
    expect(s.registry.apply(row("2026-12-01T10:00:05Z", "conv-4")).item).toBeUndefined();
  });

  it("stamps a subagent's rows with the parent's item and its cwd", () => {
    const s = createWolfStamper({ den, workspace: "/w/home", env: { WOLFPACK_MACHINE_ID: "mac-1" } });
    s.childStarted("8", "work-wolfpack-AAAAAAA", "/w/wt");
    expect(s.registry.apply(row("2026-12-01T10:00:05Z", "conv-8"))).toMatchObject({ machine: "mac-1", workspace: "/w/wt", item: "work-wolfpack-AAAAAAA" });
  });
});

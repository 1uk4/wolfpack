/** One-time removal of the retired hourly usage launchd job (work-wolfpack-jayS27B). */
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeLegacyUsageSchedule } from "./legacy-usage-schedule.js";

let home: string;
let plist: string;
beforeEach(() => {
  home = fs.mkdtempSync(join(os.tmpdir(), "legacy-usage-"));
  fs.mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  plist = join(home, "Library", "LaunchAgents", "com.wolfpack.usage-ingest.plist");
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("removeLegacyUsageSchedule", () => {
  it("boots out and deletes the plist once; a second run does nothing", async () => {
    fs.writeFileSync(plist, "<plist/>");
    const calls: string[][] = [];
    const exec = async (cmd: string, args: string[]) => void calls.push([cmd, ...args]);
    await removeLegacyUsageSchedule({ home, platform: "darwin", uid: 501, exec });
    expect(fs.existsSync(plist)).toBe(false);
    expect(calls).toEqual([["launchctl", "bootout", "gui/501/com.wolfpack.usage-ingest"]]);
    await removeLegacyUsageSchedule({ home, platform: "darwin", uid: 501, exec });
    expect(calls).toHaveLength(1);
  });

  it("does nothing when the plist is absent", async () => {
    const calls: string[][] = [];
    await removeLegacyUsageSchedule({ home, platform: "darwin", uid: 501, exec: async (c, a) => void calls.push([c, ...a]) });
    expect(calls).toEqual([]);
  });

  it("does nothing off macOS", async () => {
    fs.writeFileSync(plist, "<plist/>");
    const calls: string[][] = [];
    await removeLegacyUsageSchedule({ home, platform: "linux", uid: 501, exec: async (c, a) => void calls.push([c, ...a]) });
    expect(fs.existsSync(plist)).toBe(true);
    expect(calls).toEqual([]);
  });

  it("still removes the file and does not throw when launchctl fails", async () => {
    fs.writeFileSync(plist, "<plist/>");
    const exec = async () => {
      throw new Error("Could not find service");
    };
    await expect(removeLegacyUsageSchedule({ home, platform: "darwin", uid: 501, exec })).resolves.toBeUndefined();
    expect(fs.existsSync(plist)).toBe(false);
  });
});

import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INVENTORY_MAX_ENTRIES, InventoryEntrySchema } from "./inventory.js";
import { parseLinkFrame } from "../../link.js";
import { readMachineChannel, readMachineMode } from "../../health-lag.js";

const entry = { machine: "my-hub", kind: "workerd", id: "my-hub-wolves", version: "0.1.5", channel: "main" };

describe("inventory link frames", () => {
  it("a report frame carries entries; a bad kind, an extra-long list or a missing list is rejected", () => {
    const ok = parseLinkFrame(JSON.stringify({ t: "report", entries: [entry] }));
    expect(ok.ok && ok.frame).toMatchObject({ t: "report", entries: [{ id: "my-hub-wolves", channel: "main" }] });
    expect(parseLinkFrame(JSON.stringify({ t: "report", entries: [{ ...entry, kind: "toaster" }] })).ok).toBe(false);
    const many = Array.from({ length: INVENTORY_MAX_ENTRIES + 1 }, () => entry);
    expect(parseLinkFrame(JSON.stringify({ t: "report", entries: many })).ok).toBe(false);
    expect(parseLinkFrame(JSON.stringify({ t: "report" })).ok).toBe(false);
  });

  it("a report frame's wolves[] is optional, keeps thread focus, and is capped at 64 wolves", () => {
    const wolf = { name: "alpha", state: "online", threads: [{ id: "t1", focus: { workspace: "demo", itemId: null, since: 7 } }] };
    const ok = parseLinkFrame(JSON.stringify({ t: "report", entries: [entry], wolves: [wolf] }));
    expect(ok.ok && (ok.frame as { wolves?: unknown[] }).wolves).toEqual([wolf]);
    expect(parseLinkFrame(JSON.stringify({ t: "report", entries: [entry], wolves: [{ name: "alpha", state: "hung" }] })).ok).toBe(false);
    expect(parseLinkFrame(JSON.stringify({ t: "report", entries: [entry], wolves: Array.from({ length: 65 }, () => wolf) })).ok).toBe(false);
  });

  it("an old welcome (no inventory flag) still parses; the flag is optional and boolean", () => {
    const w = { t: "welcome", v: 1, heartbeatMs: 1000, deadAfterMs: 3000 };
    const old = parseLinkFrame(JSON.stringify(w));
    expect(old.ok && (old.frame as { inventory?: boolean }).inventory).toBeUndefined();
    const flagged = parseLinkFrame(JSON.stringify({ ...w, inventory: true }));
    expect(flagged.ok && (flagged.frame as { inventory?: boolean }).inventory).toBe(true);
  });

  it("a workerd entry keeps the host update state it reports, and drops nothing of it", () => {
    const updateState = { target: "pack", host: "my-hub", component: "workerd", state: "failed", current: "0.1.9", latest: "0.1.10", progress: null, lastCheck: null, channel: "stable", auto: "on", error: { code: "checksum", message: "The download did not match.", retryable: true } };
    const r = InventoryEntrySchema.safeParse({ ...entry, updateState });
    expect(r.success && r.data.updateState).toEqual(updateState);
    expect(InventoryEntrySchema.safeParse({ ...entry, updateState: { ...updateState, state: "exploded" } }).success).toBe(false);
  });

  it("an entry rejects negative uptime and an unknown channel", () => {
    expect(InventoryEntrySchema.safeParse({ ...entry, uptimeS: -1 }).success).toBe(false);
    expect(InventoryEntrySchema.safeParse({ ...entry, channel: "beta" }).success).toBe(false);
  });
});

describe("readMachineChannel", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chan-"));
  const file = (name: string, text: string) => {
    const f = path.join(dir, name);
    writeFileSync(f, text);
    return f;
  };
  it("reads the channel; a missing file is stable; an unreadable one is undefined", () => {
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: file("a.json", '{"channel":"main","mode":"auto"}') })).toBe("main");
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: path.join(dir, "missing.json") })).toBe("stable");
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: file("b.json", "{nope") })).toBeUndefined();
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: dir })).toBeUndefined();
  });
  it("reads the mode; a missing file or a file without a mode is button (manual) and the file is not created", () => {
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("c.json", '{"channel":"main","mode":"auto"}') })).toBe("auto");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("d.json", '{"mode":"off"}') })).toBe("off");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("e.json", "{}") })).toBe("button");
    const missing = path.join(dir, "nope.json");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: missing })).toBe("button");
    expect(existsSync(missing)).toBe(false);
  });
});

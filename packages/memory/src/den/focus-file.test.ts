import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readFocus,
  readFocusOfConversation,
  unfocusCompleted,
  writeFocus,
  writeFocusOfConversation,
  takeEndedNotice,
  readFeatureClosed,
} from "./focus-file.js";

let den: string;
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "focus-"));
});
afterEach(() => {
  rmSync(den, { recursive: true, force: true });
});

const f = (itemId: string, workspace = "acme") => ({ workspace, itemId, since: "2026-01-01T00:00:00.000Z" });

describe("focus store", () => {
  it("keeps one focus per thread id, and two threads may focus the same item", () => {
    writeFocus(den, "alpha/home", f("work-acme-T1"));
    writeFocus(den, "alpha/feature-work-acme-F1", f("work-acme-T1"));
    expect(readFocus(den, "alpha/home")?.itemId).toBe("work-acme-T1");
    expect(readFocus(den, "alpha/feature-work-acme-F1")?.itemId).toBe("work-acme-T1");
    writeFocus(den, "alpha/home", null);
    expect(readFocus(den, "alpha/home")).toBeNull();
    expect(readFocus(den, "alpha/feature-work-acme-F1")?.itemId).toBe("work-acme-T1");
  });

  it("is read back from disk by a fresh reader (survives a wolfd restart) and writes no binding file", () => {
    writeFocus(den, "alpha/home", { workspace: "acme", since: "2026-01-01T00:00:00.000Z" });
    expect(readFocus(den, "alpha/home")).toEqual({ workspace: "acme", since: "2026-01-01T00:00:00.000Z" });
    expect(existsSync(join(den, "factory", "conversations"))).toBe(false);
    expect(existsSync(join(den, "conversations"))).toBe(false);
  });

  it("resolves an engine conversation to its thread through the conversation map", () => {
    mkdirSync(join(den, "factory"), { recursive: true });
    writeFileSync(join(den, "factory", "conv-threads.json"), JSON.stringify({ "conv-7": "alpha/feature-work-acme-F1" }));
    writeFocusOfConversation(den, 7, f("work-acme-F1"));
    expect(readFocus(den, "alpha/feature-work-acme-F1")?.itemId).toBe("work-acme-F1");
    expect(readFocusOfConversation(den, 7)?.itemId).toBe("work-acme-F1");
  });

  it("unfocusCompleted clears every thread on a finished item or its feature, leaves a notice once, marks the feature thread closed", () => {
    writeFocus(den, "alpha/home", { ...f("work-acme-T1"), featureId: "work-acme-F1" });
    writeFocus(den, "alpha/feature-work-acme-F1", f("work-acme-F1"));
    writeFocus(den, "alpha/other", f("work-acme-X9"));
    const cleared = unfocusCompleted(den, { workIds: ["work-acme-F1", "work-acme-T1"], viaFeature: true, id: "work-acme-F1", title: "Feature one" });
    expect(cleared.sort()).toEqual(["alpha/feature-work-acme-F1", "alpha/home"]);
    expect(readFocus(den, "alpha/home")).toBeNull();
    expect(readFocus(den, "alpha/other")?.itemId).toBe("work-acme-X9");
    expect(takeEndedNotice(den, "alpha/home")?.title).toBe("Feature one");
    expect(takeEndedNotice(den, "alpha/home")).toBeNull();
    expect(readFeatureClosed(den, "alpha/feature-work-acme-F1")?.workId).toBe("work-acme-F1");
    expect(readdirSync(join(den, "wolfd", "focus")).every((n) => n.endsWith(".json"))).toBe(true);
  });
});

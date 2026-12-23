import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeTopic } from "../session/memory.js";
import { readSessionTopics } from "./memory-read.js";

let den: string;
afterEach(() => rmSync(den, { recursive: true, force: true }));

describe("readSessionTopics", () => {
  it("reads a live topic with no sources field as sources [], not as legacy", () => {
    den = mkdtempSync(join(tmpdir(), "session-topics-"));
    const root = join(den, ".memory", "sessions", "durable");
    writeTopic(root, { id: "plain", title: "plain", summary: "s", updated: "2026-11-13 00:00", body: "body" });
    const row = readSessionTopics(den).topics.find((t) => t.id === "plain");
    expect(row?.sources).toEqual([]);
  });
});

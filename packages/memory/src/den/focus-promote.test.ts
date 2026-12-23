import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "@wolfpack/engine";
import { consolidateSession } from "../consolidation/consolidate.js";
import { writeDenTopic } from "./den.js";
import { writeLayoutMarker } from "./layout.js";
import { writeTopic } from "../session/memory.js";

let base: string;
let den: string;
let memoryRoot: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "focus-promote-"));
  den = join(base, "den");
  memoryRoot = join(base, "sessions");
  mkdirSync(den, { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const engine = {} as unknown as Engine; // no KB roots: promote never calls the model
const session = (id: string, extra: { place?: string; work?: string } = {}) =>
  writeTopic(join(memoryRoot, "durable"), { id, title: id, summary: "s", updated: "2026-12-01 10:00", body: `body of ${id}`, ...extra });
const promote = () => consolidateSession({ engine, den: { denRoot: den, wolfName: "w1" }, memoryRoot, sessionId: "durable", skipClaims: true });
const files = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];

describe("promote into a focus den", () => {
  it("files each session topic into the place it was stamped with, and writes the place into the file", async () => {
    await writeLayoutMarker(den, new Date());
    session("in-a", { place: "workspace:A" });
    session("loose", { place: "inbox" });
    session("packy", { place: "pack" });
    session("unstamped");
    await promote();
    expect(files(join(den, "A", "topics"))).toEqual(["in-a.md"]);
    expect(files(join(den, "inbox"))).toEqual(["loose.md", "unstamped.md"]);
    expect(files(join(den, "pack", "topics"))).toEqual(["packy.md"]);
    expect(files(join(den, "memory", "topics"))).toEqual([]);
    expect(readFileSync(join(den, "A", "topics", "in-a.md"), "utf-8")).toContain("place: workspace:A");
  });

  it("never files a topic twice: an inbox topic that gains a workspace moves, and an existing workspace is not moved", async () => {
    await writeLayoutMarker(den, new Date());
    writeDenTopic(den, { id: "grows", title: "grows", summary: "s", updated: "2026-11-01 00:00", body: "body of grows" }, undefined, { kind: "inbox" });
    writeDenTopic(den, { id: "stays", title: "stays", summary: "s", updated: "2026-11-01 00:00", body: "body of stays" }, undefined, {
      kind: "workspace",
      workspace: "B",
    });
    session("grows", { place: "workspace:A" });
    session("stays", { place: "workspace:A" });
    await promote();
    expect(files(join(den, "A", "topics"))).toEqual(["grows.md"]);
    expect(files(join(den, "inbox"))).toEqual([]);
    expect(files(join(den, "B", "topics"))).toEqual(["stays.md"]);
  });

  it("leaves a legacy den exactly as before: the place stamp is ignored and topics go to memory/topics", async () => {
    session("in-a", { place: "workspace:A" });
    await promote();
    expect(files(join(den, "memory", "topics"))).toEqual(["in-a.md"]);
    expect(existsSync(join(den, "A"))).toBe(false);
    expect(readFileSync(join(den, "memory", "topics", "in-a.md"), "utf-8")).not.toContain("place:");
  });

  it("refuses a work-tagged topic that sits in a workspace place", async () => {
    await writeLayoutMarker(den, new Date());
    mkdirSync(join(den, "A", "topics"), { recursive: true });
    writeFileSync(
      join(den, "A", "topics", "tagged.md"),
      "---\nid: tagged\ntitle: t\nsummary: s\nupdated: 2026-12-01 10:00\nwork: work-wolfpack-X\nrelated: []\n---\n\nbody\n",
    );
    const msgs: string[] = [];
    const r = await consolidateSession({
      engine,
      den: { denRoot: den, wolfName: "w1" },
      memoryRoot,
      sessionId: "durable",
      skipClaims: true,
      onlyIds: ["tagged"],
      onProgress: (m) => msgs.push(m),
    });
    expect(r.topicsProcessed).toBe(0);
    expect(files(join(den, "A", "topics"))).toEqual(["tagged.md"]);
  });
});

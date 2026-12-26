import { describe, expect, it, vi } from "vitest";
import type { ActivityRecord } from "@wolfpack/protocol";
import { createMemoryBus } from "./bus.js";
import { createActivityIngest } from "./ingest.js";
import { createActorPresence } from "./actor-presence.js";
import type { ActivityStore } from "./store.js";

describe("activity ingest: a failing disk then an outbox retry", () => {
  it("shows the event live once and stores it once", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMemoryBus();
    const shown: string[] = [];
    bus.subscribe("p", (e) => void shown.push(e.id));
    const rows: ActivityRecord[] = [];
    let diskUp = false;
    const store: ActivityStore = {
      append: (r) => {
        if (!diskUp) throw new Error("ENOSPC");
        if (rows.some((x) => x.id === r.id)) return "duplicate";
        rows.push(r);
        return "stored";
      },
      readAll: () => rows,
      sizeBytes: () => 0,
    };
    const recorded: string[] = [];
    const ingest = createActivityIngest({
      bus,
      presence: createActorPresence(),
      store,
      pack: "p",
      wolfOnHost: () => true,
      onRecorded: (r) => void recorded.push(r.id),
    });
    const body = { v: 1, events: [{ v: 1, id: "e1", pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "w1" }, verb: "shipped" }] };
    const who = { tokenId: "t", hostId: "h1", worker: true };
    ingest.ingest(who, body); // the disk write fails: shown live, not stored
    diskUp = true;
    ingest.ingest(who, body); // the outbox retry
    ingest.ingest(who, body); // and a second replay
    expect(shown).toEqual(["e1"]);
    expect(rows.map((r) => r.id)).toEqual(["e1"]);
    expect(recorded).toEqual(["e1"]);
  });
});

describe("activity ingest: kb-read search tallies", () => {
  it("feeds only onKbSearch: no presence, no onEvent, no broadcast", () => {
    const bus = createMemoryBus();
    const shown: string[] = [];
    bus.subscribe("p", (e) => void shown.push(e.id));
    const seen: string[] = [];
    const ev: string[] = [];
    const presence = createActorPresence();
    const ingest = createActivityIngest({
      bus,
      presence,
      pack: "p",
      wolfOnHost: () => true,
      onEvent: (e) => void ev.push(e.id),
      onKbSearch: (e) => void seen.push(e.id),
    });
    const mk = (id: string, detail: object) => ({
      v: 1,
      id,
      pack: "",
      ts: 1_700_000_000_000,
      ttlMs: 60_000,
      actor: { kind: "wolf", wolf: "w1" },
      verb: "kb-read",
      detail,
    });
    ingest.ingest({ tokenId: "t", hostId: "h1", worker: true }, { v: 1, events: [mk("t1", { tool: "search", hits: ["kb-x-1"] }), mk("r1", { tool: "read" })] });
    expect(seen).toEqual(["t1"]);
    expect(ev).toEqual(["r1"]);
    expect(shown).toEqual(["r1"]);
  });
});

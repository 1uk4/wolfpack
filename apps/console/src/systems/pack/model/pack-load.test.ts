import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PresenceView } from "../../../shared/sdk";
import { heatOf } from "../../../shared/pack/load-heat.ts";
import { compactMb, maxTokens, packLoad } from "./pack-load.ts";

const load = (cpuPct: number, memPct: number, diskPct?: number) => ({
  cores: 8,
  cpuPct,
  memPct,
  memUsedMb: 8000,
  memTotalMb: 16_000,
  ...(diskPct !== undefined ? { diskPct, diskUsedGb: 1, diskTotalGb: 2 } : {}),
});
const machine = (id: string, name: string | null, link: "online" | "offline", entries: unknown[]) =>
  ({ id, machine: name, link, at: 0, ageS: 0, versions: {}, entries }) as PresenceView["machines"][number];
const wolf = (machine: string, name: string, state: "online" | "offline") => ({ machine, name, state, threads: [] });

describe("pack load rows", () => {
  it("lists each reporting machine with its load and its wolves' memory share and 24 h tokens, online machines first", () => {
    const p: PresenceView = {
      machines: [
        machine("old-host", "zeta", "offline", [{ machine: "zeta", kind: "workerd", id: "old-host", load: load(99, 99) }]),
        machine("lap", "laptop", "online", [
          { machine: "laptop", kind: "workerd", id: "lap", load: load(35, 72.5, 91) },
          { machine: "laptop", kind: "wolfd", id: "bear", parent: "lap", rssMb: 1600, cpuPct: 12, tokens24h: { input: 1000, output: 234, usd: 0.5 } },
          { machine: "laptop", kind: "wolfd", id: "asleep", parent: "lap", rssMb: 300 },
          { machine: "laptop", kind: "console", id: "console" },
        ]),
        machine("hub-only", "hub", "online", []), // no workerd: not a row
      ],
      wolves: [wolf("lap", "bear", "online"), wolf("lap", "asleep", "offline"), wolf("old-host", "ghost", "online")],
      consoles: [],
      hub: { machine: "hub", entry: { machine: "hub", kind: "hubd", id: "hubd" } },
    };
    const rows = packLoad(p);
    assert.deepEqual(
      rows.map((r) => r.name),
      ["laptop", "zeta"],
    );
    assert.deepEqual(rows[0], {
      id: "lap",
      name: "laptop",
      machine: "laptop",
      online: true,
      at: 0,
      cpuPct: 35,
      memPct: 72.5,
      memTotalMb: 16_000,
      loadPct: 72.5,
      diskPct: 91,
      heat: "warm",
      diskHeat: "hot",
      wolves: [
        { name: "asleep", online: false }, // offline: no live figures
        { name: "bear", online: true, rssMb: 1600, memShare: 10, cpuPct: 12, tokens: 1234, usd: 0.5 },
      ],
    });
    // An offline machine keeps its name and wolves but shows no stale load.
    assert.deepEqual(rows[1], {
      id: "old-host",
      name: "zeta",
      machine: "zeta",
      online: false,
      at: 0,
      heat: "ok",
      diskHeat: "ok",
      wolves: [{ name: "ghost", online: false }],
    });
  });

  it("a machine from an older workerd (no load) is a row without figures", () => {
    const rows = packLoad({
      machines: [machine("m", null, "online", [{ machine: "m", kind: "workerd", id: "m" }])],
      wolves: [],
      consoles: [],
      hub: { machine: "h", entry: { machine: "h", kind: "hubd", id: "hubd" } },
    });
    assert.deepEqual(rows, [{ id: "m", name: "m", online: true, at: 0, heat: "ok", diskHeat: "ok", wolves: [] }]);
  });

  it("heat: amber from 70%, red from 90%", () => {
    assert.deepEqual([undefined, 0, 69.9, 70, 89.9, 90, 100].map(heatOf), ["ok", "ok", "ok", "warm", "warm", "hot", "hot"]);
  });

  it("formats memory compactly", () => {
    assert.deepEqual([420, 1536].map(compactMb), ["420M", "1.5G"]);
  });
});

describe("maxTokens", () => {
  it("is the largest wolf token count across all machines, 0 with none", () => {
    const m = (wolves: { tokens?: number }[]) =>
      ({ id: "x", name: "x", online: true, heat: "ok", diskHeat: "ok", wolves: wolves.map((w, i) => ({ name: `w${i}`, online: true, ...w })) }) as never;
    assert.equal(maxTokens([m([{ tokens: 500 }, {}]), m([{ tokens: 9000 }])]), 9000);
    assert.equal(maxTokens([m([{}])]), 0);
  });
});

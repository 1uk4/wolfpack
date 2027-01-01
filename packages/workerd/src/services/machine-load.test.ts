import { describe, expect, it } from "vitest";
import { createLoadSampler, type LoadDeps } from "./machine-load.js";

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** A fake machine: two cores, 16 GB, a 500 GB home disk, and a ps table the test rewrites between samples. */
function fake(over: Partial<LoadDeps> = {}) {
  const state = {
    t: 1_000_000,
    ticks: [
      { idle: 1000, total: 2000 },
      { idle: 1000, total: 2000 },
    ],
    ps: "",
    vmStat: "",
    calls: [] as string[],
  };
  const deps: Partial<LoadDeps> = {
    now: () => state.t,
    cpuTicks: () => state.ticks.map((c) => ({ ...c })),
    totalMem: () => 16 * GB,
    freeMem: () => 4 * GB,
    platform: "linux",
    run: async (cmd) => {
      state.calls.push(cmd);
      if (cmd === "ps") return state.ps;
      if (cmd === "vm_stat") return state.vmStat;
      throw new Error("unexpected");
    },
    disk: async () => ({ total: 500 * GB, avail: 125 * GB }),
    home: "/home/x",
    minWindowMs: 5_000,
    ...over,
  };
  return { state, sampler: createLoadSampler(deps) };
}

// pid ppid rss(KB) time
const table = (wolfCpu: string, childCpu: string) =>
  [
    "    1     0   1000 00:00:01",
    `  100     1 204800 ${wolfCpu}`, // the wolfd: 200 MB
    `  101   100 102400 ${childCpu}`, // a child it runs: 100 MB
    "  102   101  51200 00:00:00", // a grandchild: 50 MB
    "  200     1 512000 01:00:00", // another process, not the wolf's
    "garbage line",
  ].join("\n");

describe("machine load sampler", () => {
  it("reports cores, CPU over the interval, used memory and the home disk", async () => {
    const { state, sampler } = fake();
    const first = await sampler.sample([]);
    expect(first.machine).toEqual({
      cores: 2,
      cpuPct: 0, // no previous sample yet
      memPct: 75,
      memUsedMb: 12 * 1024,
      memTotalMb: 16 * 1024,
      diskPct: 75,
      diskUsedGb: 375,
      diskTotalGb: 500,
    });
    state.t += 30_000;
    state.ticks = state.ticks.map((c) => ({ idle: c.idle + 25, total: c.total + 100 })); // 75% busy
    expect((await sampler.sample([])).machine?.cpuPct).toBe(75);
  });

  it("sums each wolf's process tree: memory now, CPU as % of one core over the interval", async () => {
    const { state, sampler } = fake();
    state.ps = table("00:00:10", "00:00:05");
    const first = await sampler.sample([{ name: "alpha", pid: 100 }]);
    expect(first.wolves.get("alpha")).toEqual({ rssMb: 350, cpuPct: 0 });
    state.t += 30_000;
    state.ps = table("00:00:25", "00:00:35"); // +15 s and +30 s of CPU in 30 s: 1.5 cores
    expect((await sampler.sample([{ name: "alpha", pid: 100 }])).wolves.get("alpha")).toEqual({ rssMb: 350, cpuPct: 150 });
  });

  it("a sample within the minimum window repeats the last CPU figures instead of measuring a sliver", async () => {
    const { state, sampler } = fake();
    state.ps = table("00:00:00", "00:00:00");
    await sampler.sample([{ name: "alpha", pid: 100 }]);
    state.t += 30_000;
    state.ticks = state.ticks.map((c) => ({ idle: c.idle + 50, total: c.total + 100 }));
    state.ps = table("00:00:30", "00:00:00");
    const full = await sampler.sample([{ name: "alpha", pid: 100 }]);
    state.t += 500;
    state.ticks = state.ticks.map((c) => ({ idle: c.idle, total: c.total + 100 })); // a 100% busy half second
    state.ps = table("00:00:31", "00:00:00");
    const sliver = await sampler.sample([{ name: "alpha", pid: 100 }]);
    expect(sliver.machine?.cpuPct).toBe(full.machine?.cpuPct);
    expect(sliver.wolves.get("alpha")?.cpuPct).toBe(100);
  });

  it("measures again after the clock steps back instead of repeating the old CPU figure", async () => {
    const { state, sampler } = fake();
    await sampler.sampleMachine();
    state.t -= 60_000;
    state.ticks = state.ticks.map((c) => ({ idle: c.idle + 25, total: c.total + 100 }));
    expect((await sampler.sampleMachine())?.cpuPct).toBe(75);
  });

  it("leaves out a wolf whose process is gone, and restarts its CPU baseline when its pid changes", async () => {
    const { state, sampler } = fake();
    state.ps = table("00:00:10", "00:00:00");
    expect((await sampler.sample([{ name: "gone", pid: 999 }])).wolves.has("gone")).toBe(false);
    await sampler.sample([{ name: "alpha", pid: 100 }]);
    state.t += 30_000;
    state.ps = "  300     1 10240 00:00:02";
    expect((await sampler.sample([{ name: "alpha", pid: 300 }])).wolves.get("alpha")).toEqual({ rssMb: 10, cpuPct: 0 });
  });

  it("forgets a wolf that is no longer online, so its CPU baseline restarts when it returns", async () => {
    const { state, sampler } = fake();
    state.ps = table("00:00:10", "00:00:00");
    await sampler.sample([{ name: "alpha", pid: 100 }]);
    state.t += 10_000;
    await sampler.sample([{ name: "beta", pid: 100 }]); // alpha left the roots
    state.t += 10_000;
    state.ps = table("00:01:10", "00:00:00");
    expect((await sampler.sample([{ name: "alpha", pid: 100 }])).wolves.get("alpha")!.cpuPct).toBe(0); // fresh baseline, not 60 s over 20 s
  });

  it("macOS counts inactive, speculative and purgeable pages as available (free memory alone overstates use)", async () => {
    const { state, sampler } = fake({ platform: "darwin", freeMem: () => 1 * GB });
    state.vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               65536.", // 1 GB
      "Pages active:                            300000.",
      "Pages inactive:                          131072.", // 2 GB
      "Pages speculative:                        32768.", // 0.5 GB
      "Pages purgeable:                          32768.", // 0.5 GB
    ].join("\n");
    expect((await sampler.sample([])).machine).toMatchObject({ memUsedMb: 12 * 1024, memPct: 75 });
  });

  it("a failing ps, vm_stat or disk read drops only that part; nothing throws", async () => {
    const { sampler } = fake({
      platform: "darwin",
      run: async () => {
        throw new Error("no ps");
      },
      disk: async () => {
        throw new Error("no statfs");
      },
    });
    const s = await sampler.sample([{ name: "alpha", pid: 100 }]);
    expect(s.wolves.size).toBe(0);
    expect(s.machine).toEqual({ cores: 2, cpuPct: 0, memPct: 75, memUsedMb: 12 * 1024, memTotalMb: 16 * 1024 });
  });

  it("does not run ps when no wolf is online", async () => {
    const { state, sampler } = fake();
    await sampler.sample([]);
    expect(state.calls).toEqual([]);
  });

  it("two overlapping samples share one process listing", async () => {
    const { state, sampler } = fake();
    state.ps = table("00:00:10", "00:00:05");
    const [a, b] = await Promise.all([sampler.sample([{ name: "w", pid: 100 }]), sampler.sample([{ name: "w", pid: 100 }])]);
    expect(state.calls).toEqual(["ps"]);
    expect(b).toBe(a);
  });

  it("with a 900 ms window the machine CPU is fresh at 1 s apart (machine-only mode runs no ps)", async () => {
    const { state, sampler } = fake({ minWindowMs: 900 });
    await sampler.sampleMachine();
    state.t += 1000;
    state.ticks = [
      { idle: 1100, total: 2200 },
      { idle: 1100, total: 2200 },
    ];
    expect((await sampler.sampleMachine())?.cpuPct).toBe(50);
    state.t += 1000;
    state.ticks = [
      { idle: 1300, total: 2400 },
      { idle: 1300, total: 2400 },
    ];
    expect((await sampler.sampleMachine())?.cpuPct).toBe(0);
    expect(state.calls).not.toContain("ps");
  });
});

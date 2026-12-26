import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hubRoots } from "../../ports/layout.js";
import { createGraduationJobs } from "./graduation-job.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const rig = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-graddisk-"));
  tmp.push(dataDir);
  const jobs = createGraduationJobs({
    roots: hubRoots(dataDir),
    dataDir,
    now: () => new Date("2026-12-02T00:00:00.000Z"),
    settings: () => ({}) as never,
    engine: () => {
      throw new Error("unused");
    },
    lane: async () => () => {},
    busy: async () => ({ busy: false }),
    flush: async () => ({}) as never,
    observations: { read: async () => ({ observations: [], pending: null }) },
  });
  const dir = join(dataDir, "graduation");
  return { jobs, dir, file: join(dir, "work-acme-aaaaaaa.json") };
};
const ID = "work-acme-aaaaaaa";

describe("graduation rows on disk", () => {
  it("finish writes the row as compact JSON with no trailing newline and no tmp left", async () => {
    const { jobs, dir, file } = rig();
    await jobs.finish(ID, "grad-1", { graduated: true, entries: ["t1"], archived: ["x"], lateFolded: 0, unbound: 0, closedThreads: [] } as never);
    expect(readFileSync(file, "utf8")).toBe(
      '{"jobId":"grad-1","state":"graduated","result":{"graduated":true,"entries":["t1"],"archived":["x"],"lateFolded":0,"unbound":0,"closedThreads":[]}}',
    );
    expect(readdirSync(dir)).toEqual(["work-acme-aaaaaaa.json"]);
    expect((await jobs.status(ID)).state).toBe("graduated");
  });

  it("a hand-written graduated row loads; clear removes it", async () => {
    const { jobs, dir, file } = rig();
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '{"jobId":"g9","state":"graduated","result":{"graduated":false}}\n');
    expect(await jobs.status(ID)).toEqual({ state: "graduated", jobId: "g9", result: { graduated: false } });
    await jobs.clear(ID);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a missing or corrupt row reads as none", async () => {
    const { jobs, dir, file } = rig();
    expect(await jobs.status(ID)).toEqual({ state: "none" });
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '{"jobId":');
    expect(await jobs.status(ID)).toEqual({ state: "none" });
  });

  it("an expired preview row is deleted on read", async () => {
    const { jobs, dir, file } = rig();
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '{"jobId":"g","state":"preview_ready","expiresAt":"2026-12-01T00:00:00.000Z"}');
    expect(await jobs.status(ID)).toEqual({ state: "none" });
    expect(readdirSync(dir)).toEqual([]);
  });
});

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DELAY, flakeRepo, LIB, TEST } from "./__fixtures__/flake-world.js";
import { readProof } from "./proof.js";
import { type ProvePort, runProve } from "./prove.js";
import { runRepro } from "./repro.js";

let fx: ReturnType<typeof flakeRepo>;
beforeEach(() => void (fx = flakeRepo()));
afterEach(() => fx.remove());

/** A run of the racy test with a recorded repro: real, or written as `repro` would with the given failure count. */
function world(o: Parameters<typeof fx.world>[0] = {}) {
  const w = fx.world(o);
  const port: ProvePort = { ...w.port, passes: { min: 3, max: 3 } };
  const record = (failures: number) => {
    const run = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { baseSha: string };
    const modes = { plain: { runs: 2, failures, errors: 0, ignoredTimeouts: 0, errorLines: [], medianMs: 500, durationsMs: [500, 500] } };
    const repro = { startedAt: "2026-01-01T00:00:00Z", baseSha: run.baseSha, platform: process.platform, cpus: 2, complete: true, modes };
    writeFileSync(join(w.dir, "repro.json"), JSON.stringify({ version: 1, repros: [repro] }));
  };
  const write = (file: string, text: string) => writeFileSync(join(fx.repo, file), text);
  return { ...w, port, record, write };
}

const AWAITED = TEST.replace("void load(box)", "await load(box)");
const burners = (): string => spawnSync("pgrep", ["-P", String(process.pid), "-f", "slice"], { encoding: "utf8" }).stdout.trim();

describe("ci flake prove", () => {
  it("proves a fix under the recorded delay, and leaves no delay or process behind", async () => {
    const w = world();
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    w.write("a.test.mjs", AWAITED);
    expect(await runProve([w.id], w.port)).toBe(0);
    expect(readProof(w.dir)).toMatchObject({
      id: w.id,
      condition: { mode: "delay", delay: { file: "lib.mjs", ms: 900 } },
      before: { runs: 2, failures: 2 },
      required: 3,
      after: { runs: 3 },
      changed: ["a.test.mjs"],
    });
    expect(readFileSync(join(fx.repo, "lib.mjs"), "utf8")).toBe(LIB);
    expect(existsSync(join(w.dir, "delay.json"))).toBe(false);
    expect(burners()).toBe("");
  });

  it("exits 3 at the first failure of code that still fails, leaving no proof, not even an older one", async () => {
    const w = world();
    w.record(2);
    writeFileSync(join(w.dir, "proof.json"), "{}");
    w.write("a.test.mjs", AWAITED);
    w.write("lib.mjs", LIB.replace('"ready"', '"late"'));
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 3, message: expect.stringContaining("1 of 1 runs failed") });
    expect(existsSync(join(w.dir, "proof.json"))).toBe(false);
  });

  it("exits 3 without a recorded failure, and 4 for a weakened test, running nothing", async () => {
    const w = world();
    w.record(1);
    w.write("a.test.mjs", AWAITED);
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 3 });
    w.record(2);
    w.write("a.test.mjs", AWAITED.replace('expect(box.value).toBe("ready");', ""));
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("assertion removed") });
    expect(w.pids()).toEqual([]);
  });

  it("exits 4 once the fix changed the delayed line, even by a comment: the delay is never moved", async () => {
    const w = world();
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    w.write("a.test.mjs", AWAITED);
    w.write("lib.mjs", LIB.replace('box.value = "ready";', 'box.value = "ready"; // fixed'));
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("no longer fits") });
    await expect(runProve([w.id, "--before", 'box.value = "ready"; // fixed'], w.port)).rejects.toMatchObject({ exitCode: 2 });
  });

  it("exits 4 when the fix made the delayed function synchronous: the same wait no longer fits", async () => {
    const w = world();
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    w.write("a.test.mjs", AWAITED);
    w.write("lib.mjs", LIB.replace("async ", ""));
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("no longer fits") });
  });

  it("exits 4 when the delayed line survives only in code that never runs: the delay never ran", async () => {
    const w = world();
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    w.write("a.test.mjs", AWAITED);
    w.write("lib.mjs", `${LIB.replace('"ready";', '"ready"; // fixed')}export ${LIB.replace("export ", "").replace("load", "unused")}`);
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("the delay never ran") });
    expect(readProof(w.dir)).toBeUndefined();
    expect(existsSync(join(w.dir, "delay.hit"))).toBe(false);
  });

  /** A slow file: the racy test beside a neighbour that leaves a mark when it runs. */
  const slow = { fileMs: 171_942, files: { "a.test.mjs": `${TEST}it("neighbour", () => appendFileSync(process.env.SEEN, "0 neighbour\\n"));\n` } };
  const fixed = slow.files["a.test.mjs"].replace("void load(box)", "await load(box)");

  it("proves a slow file's fix the way it was reproduced, with the target alone, and says so", async () => {
    const w = world(slow);
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    w.write("a.test.mjs", fixed);
    expect(await runProve([w.id], w.port)).toBe(0);
    expect(readProof(w.dir)).toMatchObject({ condition: { mode: "delay", alone: true }, after: { runs: 3 } });
    expect(readFileSync(w.seen, "utf8")).not.toContain("neighbour");
    expect(w.out.at(-1)).toContain("only the target test was run, not the whole file");
  });

  it("exits 4 when the fixed code no longer lets the target run alone, as it did before", async () => {
    const w = world(slow);
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    w.write("a.test.mjs", `${fixed}it("loads in time", () => {});\n`);
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("measured the same way") });
  });

  it("parks only for passes a whole run could not hold, not for a night that is nearly over", async () => {
    const w = world({ fileMs: 3000, minutes: 1 });
    const file = join(w.dir, "state.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as { baseSha: string; createdAt: string };
    const start = Date.parse(state.createdAt);
    w.port.now = () => new Date(start);
    const prove = async (passMs: number, startedMsAgo: number) => {
      writeFileSync(file, JSON.stringify({ ...state, createdAt: new Date(start - startedMsAgo).toISOString() }));
      const plain = {
        runs: 2,
        failures: 2,
        errors: 0,
        ignoredTimeouts: 0,
        errorLines: [],
        medianMs: passMs,
        durationsMs: [passMs, passMs],
        passMs: [passMs, passMs],
      };
      const repro = { startedAt: "2026-01-01T00:00:00Z", baseSha: state.baseSha, platform: process.platform, cpus: 2, complete: true, modes: { plain } };
      writeFileSync(join(w.dir, "repro.json"), JSON.stringify({ version: 1, repros: [repro] }));
      return (await runProve([w.id], w.port).catch((e: unknown) => e)) as { exitCode: number; message: string };
    };
    w.write("a.test.mjs", AWAITED);
    // 3 passes of 30 s: more than the minute a run has.
    expect(await prove(30_000, 0)).toMatchObject({ exitCode: 124, message: expect.stringMatching(/cannot fit.*parked/) });
    // The same with an hour and a minute per run: only tonight is too short.
    const late = await prove(30_000, 3_600_000);
    expect(late).toMatchObject({ exitCode: 124, message: expect.stringMatching(/no longer fit.*Finish as failed/) });
    expect(late.message).not.toContain("parked");
  });

  it("removes an older proof even when it exits for the deadline", async () => {
    const w = world({ minutes: -1 });
    writeFileSync(join(w.dir, "proof.json"), "{}");
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 124 });
    expect(existsSync(join(w.dir, "proof.json"))).toBe(false);
  });

  it("takes a timeout as seen from the plain and load modes, not from the delay mode", async () => {
    const w = world();
    const slower = AWAITED.replace("}, 60_000);", "}, 90_000);");
    const timedOut = { runs: 2, failures: 2, errors: 0, ignoredTimeouts: 0, errorLines: ["Test timed out in 60000ms"], medianMs: 500, durationsMs: [500] };
    const run = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { baseSha: string };
    const record = (mode: string) => {
      const modes = { plain: { ...timedOut, errorLines: [] }, [mode]: timedOut };
      const repro = { startedAt: "2026-01-01T00:00:00Z", baseSha: run.baseSha, platform: process.platform, cpus: 2, complete: true, modes };
      writeFileSync(join(w.dir, "repro.json"), JSON.stringify({ version: 1, repros: [repro] }));
    };
    w.write("a.test.mjs", slower);
    const prove = () => runProve([w.id, "--timeout-evidence", "timed out at 60 s"], w.port);
    record("delay");
    await expect(prove()).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("timeout raised") });
    record("load");
    expect(await prove()).toBe(0);
  });

  it("takes a delay result as the condition only when the delay ran in every run", async () => {
    const w = world();
    const run = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { baseSha: string };
    const failed = { runs: 2, failures: 2, errors: 0, ignoredTimeouts: 0, errorLines: [], medianMs: 500, durationsMs: [500, 500] };
    w.write("a.test.mjs", AWAITED);
    // Recorded before hits were, or with a run that did not reach the delayed line.
    for (const delay of [failed, { ...failed, hits: 1 }]) {
      const delayed = { file: "lib.mjs", before: 'box.value = "ready";', ms: 900 };
      const repro = {
        startedAt: "2026-01-01T00:00:00Z",
        baseSha: run.baseSha,
        platform: process.platform,
        cpus: 2,
        complete: true,
        delay: delayed,
        modes: { delay },
      };
      writeFileSync(join(w.dir, "repro.json"), JSON.stringify({ version: 1, repros: [repro] }));
      await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 3 });
    }
  });

  it("proves a flagged fix, keeping the flags in the proof and printing them to paste into the PR", async () => {
    const w = world();
    w.record(2);
    w.write("a.test.mjs", AWAITED.replace('toBe("ready")', 'toMatch("ready")'));
    expect(await runProve([w.id], w.port)).toBe(0);
    const flags = readProof(w.dir)!.flags!;
    expect(flags).toEqual([expect.stringContaining('-> expect(box.value).toMatch("ready")')]);
    expect(w.out.at(-1)).toContain(`DRAFT PR`);
    expect(w.out.at(-1)).toContain(`~~~~text\n${flags[0]}\n~~~~`);
  });

  it("builds a fix in compiled code before running it", async () => {
    const test = TEST.replace("./lib.mjs", "./dist/lib.mjs");
    const w = world({ files: { "a.test.mjs": test, ".gitignore": "node_modules\ndist\n" } });
    const build = () => {
      mkdirSync(join(fx.repo, "dist"), { recursive: true });
      w.write("dist/lib.mjs", readFileSync(join(fx.repo, "lib.mjs"), "utf8"));
    };
    build();
    w.record(2);
    // The fix sets the value at once; only the built copy is what the test loads.
    w.write("lib.mjs", 'export function load(box) {\n  box.value = "ready";\n  return Promise.resolve();\n}\n');
    w.write("dist/lib.mjs", "export async function load() {}\n");
    w.port.buildSteps = () => [{ cmd: "build", args: [] }];
    w.port.step = async () => (build(), "ok");
    expect(await runProve([w.id], w.port)).toBe(0);
  });
});

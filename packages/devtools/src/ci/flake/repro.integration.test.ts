import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DELAY, flakeRepo, LIB, TEST } from "./__fixtures__/flake-world.js";
import { startLoad } from "./load.js";
import { runRepro } from "./repro.js";

let fx: ReturnType<typeof flakeRepo>;
let root = "";
let repo = "";
let world: ReturnType<typeof flakeRepo>["world"];
beforeEach(() => {
  fx = flakeRepo();
  ({ root, repo, world } = fx);
});
afterEach(() => fx.remove());

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Load burners that are still children of this test process. */
const burners = (): string => spawnSync("pgrep", ["-P", String(process.pid), "-f", "slice"], { encoding: "utf8" }).stdout.trim();
const exit = (p: Promise<number>): Promise<number> => p.catch((err: { exitCode?: number }) => err.exitCode ?? -1);

describe("ci flake repro", () => {
  it("reproduces a race with a delay, stops at 5 failures, and leaves the file and the processes as they were", async () => {
    const w = world();
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    expect(w.out[0]!.split("\n")[0]).toBe("plain 0/2 · load 0/2 · delay 5/5");
    expect(w.out[0]).toContain("reproduced by: delay");
    expect(readFileSync(join(repo, "lib.mjs"), "utf8")).toBe(LIB);
    expect(existsSync(join(w.dir, "delay.json"))).toBe(false);
    expect(w.results()[0]).toMatchObject({ complete: true, cpus: 2, delay: { ms: 900 }, modes: { load: { load: { nice: 10 } } } });
    expect(w.results()[0]!.modes.delay!.errorLines).toEqual([expect.stringContaining("expected undefined to be 'ready'")]);
    // A fresh process per run, with CI set, none of them left.
    expect(new Set(w.pids()).size).toBe(9);
    expect(readFileSync(w.seen, "utf8")).toContain(" true\n");
    expect(w.pids().filter(alive)).toEqual([]);
    expect(burners()).toBe("");
  });

  it("delays with an await in async code and ES modules, and blocks in sync functions and CommonJS", async () => {
    const test = `import { it } from "vitest";
import "./lib.mjs";
import "./top.cjs";
import "./bare/top.js";
import "./typed.ts";
it("loads in time", () => {});
`;
    const files = {
      "a.test.mjs": test,
      "lib.mjs": "export const top = 1;\nexport function sync() {\n  return 2;\n}\nsync();\n",
      "top.cjs": "globalThis.cjs = 1;\n",
      "bare/package.json": "{}",
      "bare/top.js": "globalThis.bare = 1;\n",
      "typed.ts": "export const typed: number = 1;\nexport function read(): number {\n  return typed;\n}\nread();\n",
    };
    const w = world({ files });
    w.port.runs = { plain: 0, load: 0, delay: 1 };
    const lines = [
      ["lib.mjs", "export const top = 1;", "await"],
      ["lib.mjs", "return 2;", "block"],
      ["top.cjs", "globalThis.cjs = 1;", "block"],
      ["bare/top.js", "globalThis.bare = 1;", "block"],
      ["typed.ts", "export const typed: number = 1;", "await"],
      ["typed.ts", "return typed;", "block"],
    ] as const;
    for (const [file, before] of lines) await exit(runRepro([w.id, "--delay", file, "--before", before, "--ms", "5"], w.port));
    expect(w.results().map((r) => [r.delay?.wait, r.modes.delay!.errors, r.modes.delay!.hits])).toEqual(lines.map(([, , wait]) => [wait, 0, 1]));
    expect(existsSync(join(w.dir, "delay.hit"))).toBe(false);
  });

  it("reports how many runs the delay ran in, and warns when it ran in none", async () => {
    const w = world({ files: { "a.test.mjs": TEST, "unused.mjs": "export function never() {\n  return 1;\n}\n" } });
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    expect(w.out[0]).toContain("delay ran in 2/2 runs");
    await exit(runRepro([w.id, "--delay", "unused.mjs", "--before", "return 1;", "--ms", "5"], w.port));
    // The world prints warnings and the report into one list, the warning first.
    expect(w.out[1]).toContain("the delay never ran");
    expect(w.out[2]).toContain("delay ran in 0/2 runs");
  });

  it("says which condition reproduced, and counts no delay that did not run every time", async () => {
    // Fails in every second process; only the first of those reaches the delayed line.
    const odd = `import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { never } from "./unused.mjs";
const first = !existsSync(process.env.SEEN);
writeFileSync(process.env.SEEN, "");
it("loads in time", () => { if (first) never(); expect(1).toBe(2); });
`;
    const w = world({ files: { "a.test.mjs": odd, "unused.mjs": "export function never() {\n  return 1;\n}\n" } });
    w.port.runs = { plain: 0, load: 0, delay: 3 };
    const args = [w.id, "--delay", "unused.mjs", "--before", "return 1;", "--ms", "5"];
    expect(await runRepro(args, w.port)).toBe(3);
    expect(w.out.at(-1)).toContain("not reproduced: the delay failed 3 times but ran in only 1 of 3 runs");
  });

  it("runs only the delay mode once an earlier repro of this run has plain and load results", async () => {
    const w = world();
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    expect(Object.keys(w.results()[1]!.modes)).toEqual(["delay"]);
    const again = w.out[1]!.split("\n");
    expect(again[0]).toBe("plain 0/2 · load 0/2 · delay 5/5");
    expect(again[1]).toBe(`plain and load: from the repro of ${w.results()[0]!.startedAt}`);
    expect(new Set(w.pids()).size).toBe(14);
  });

  it("measures the delay first when there are no earlier plain and load results", async () => {
    const w = world();
    w.port.runs = { plain: 50, load: 0, delay: 1 };
    w.port.signals = w.signals;
    const done = exit(runRepro([w.id, ...DELAY], w.port));
    while (!existsSync(join(w.dir, "repro.json")) || !Object.keys(w.results()[0]!.modes).includes("plain")) await new Promise((r) => setTimeout(r, 20));
    expect(w.results()[0]!.modes.delay).toMatchObject({ runs: 1 });
    w.signals.emit("SIGTERM");
    await done;
  });

  it("exits 1 when the target never ran, after printing and saving the results, adding to earlier ones", async () => {
    const w = world({ name: "is not there" });
    w.port.runs = { plain: 1, load: 0, delay: 0 };
    const neverRan = { exitCode: 1, message: expect.stringMatching(/never ran: the target test did not run.*repro\.json/) };
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject(neverRan);
    await expect(runRepro([w.id, "--json"], w.port)).rejects.toMatchObject(neverRan);
    expect(w.out).toHaveLength(2);
    expect(w.out[0]).toContain("plain 0/1 (1 errors)");
    expect(JSON.parse(w.out[1]!)).toMatchObject({ reproduced: false, complete: true, modes: { plain: { errors: 1 } } });
    expect(w.results()).toHaveLength(2);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 1, errors: 1, failures: 0 });
  });

  it("exits 3 when some run reached the test, even if others did not", async () => {
    // Registers the test in the first run only.
    const once = `import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
if (!existsSync(process.env.SEEN)) it("loads in time", () => expect(1).toBe(1));
else it("renamed", () => {});
writeFileSync(process.env.SEEN, "");
`;
    const w = world({ files: { "a.test.mjs": once } });
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    expect(await runRepro([w.id], w.port)).toBe(3);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, errors: 1, failures: 0 });
  });

  it("does not count a pass in a run that otherwise failed", async () => {
    for (const extra of ['afterAll(() => { throw new Error("hook"); });', 'setTimeout(() => { throw new Error("late"); });']) {
      const test = `import { afterAll, it } from "vitest";\nit("loads in time", async () => { await new Promise((r) => globalThis.setImmediate(r)); });\n${extra}\n`;
      const own = flakeRepo();
      try {
        const w = own.world({ files: { "a.test.mjs": test } });
        w.port.runs = { plain: 1, load: 0, delay: 0 };
        await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 1 });
        expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 1, errors: 1, failures: 0 });
      } finally {
        own.remove();
      }
    }
  });

  it("builds before measuring, so an old build cannot stand in for the original code", async () => {
    const w = world({ files: { "a.test.mjs": TEST.replace("./lib.mjs", "./dist/lib.mjs"), ".gitignore": "node_modules\ndist\n" } });
    mkdirSync(join(repo, "dist"));
    writeFileSync(join(repo, "dist/lib.mjs"), "export async function load() {}\n");
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    w.port.buildSteps = () => [{ cmd: "build", args: [] }];
    w.port.step = async () => (writeFileSync(join(repo, "dist/lib.mjs"), LIB), "ok");
    expect(await runRepro([w.id], w.port)).toBe(3);
  });

  it("refuses a changed worktree, a line that is not unique, a symlink and a path outside, running nothing", async () => {
    const w = world({ files: { "a.test.mjs": TEST, "two.mjs": "x();\nx();\n" } });
    const delay = (file: string) => runRepro([w.id, "--delay", file, "--before", "x();", "--ms", "5"], w.port);
    await expect(delay("two.mjs")).rejects.toThrow("matches 2");
    await expect(delay("../seen")).rejects.toThrow("not a file of the worktree");
    writeFileSync(join(root, "outside.mjs"), "x();\n");
    mkdirSync(join(repo, "node_modules", "sub"));
    writeFileSync(join(repo, ".git", "info", "exclude"), "link.mjs\n");
    symlinkSync(join(root, "outside.mjs"), join(repo, "link.mjs"));
    await expect(delay("link.mjs")).rejects.toThrow("symlink");
    writeFileSync(join(repo, "lib.mjs"), `${LIB}// edited\n`);
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("original code") });
    expect(w.pids()).toEqual([]);
  });

  it("restores and rebuilds a compiled file left delayed by a killed run", async () => {
    const pkg = { "a.test.mjs": TEST, "pkg/package.json": '{"scripts":{"build":"x"}}', "pkg/src/lib.mjs": LIB, "pkg/dist/.keep": "" };
    const w = world({ files: pkg });
    const edited = `${LIB}// delayed\n`;
    const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
    // What a SIGKILL between insert and restore leaves behind.
    writeFileSync(join(w.dir, "delay.bak"), LIB);
    writeFileSync(join(w.dir, "delay.json"), JSON.stringify({ file: "pkg/src/lib.mjs", before: sha(LIB), after: sha(edited), pkg: "pkg" }));
    writeFileSync(join(repo, "pkg/src/lib.mjs"), edited);
    w.port.runs = { plain: 1, load: 0, delay: 0 };
    await runRepro([w.id], w.port);
    expect(readFileSync(join(repo, "pkg/src/lib.mjs"), "utf8")).toBe(LIB);
    expect(w.builds).toEqual([`${join(repo, "pkg")} false`]);
  });

  it("takes the delay out and kills the test when signalled mid-run", async () => {
    const w = world({ env: { HANG: "1" } });
    w.port.runs = { plain: 0, load: 0, delay: 1 };
    const done = exit(runRepro([w.id, ...DELAY], w.port));
    while (!readFileSync(join(repo, "lib.mjs"), "utf8").includes("setTimeout(900)")) await new Promise((r) => setTimeout(r, 20));
    w.signals.emit("SIGTERM");
    expect(await done).toBe(1);
    expect(readFileSync(join(repo, "lib.mjs"), "utf8")).toBe(LIB);
    expect(existsSync(join(w.dir, "delay.json"))).toBe(false);
  });

  it("counts a run that passes its own limit as a timeout", async () => {
    const w = world({ env: { HANG: "1" } });
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    w.port.runLimitMs = 1500;
    expect(await runRepro([w.id], w.port)).toBe(0);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, failures: 2 });
    expect(w.out.at(-1)).toContain("reproduced by: plain");
  });

  /** The target and a neighbour that leaves a mark when it runs. */
  const withNeighbour = (target = 'it("loads in time", () => {});') => `import { appendFileSync } from "node:fs";
import { describe, it } from "vitest";
${target}
it("neighbour", () => appendFileSync(process.env.SEEN, "0 neighbour\\n"));
`;
  const SLOW = 171_942;
  const once = { plain: 1, load: 0, delay: 0 };

  it("runs only the target test of a slow file, and says the others were left out", async () => {
    const w = world({ fileMs: SLOW, files: { "a.test.mjs": withNeighbour() } });
    w.port.runs = once;
    expect(await runRepro([w.id], w.port)).toBe(3);
    expect(existsSync(w.seen)).toBe(false);
    expect(w.results()[0]).toMatchObject({ alone: true, modes: { plain: { runs: 1, errors: 0, failures: 0 } } });
    expect(w.out[0]).toContain("only the target test ran (the whole file took 172s in CI)");
    expect(w.out[0]).toContain("other tests in the file were left out, so this is no proof there is no flake");
  });

  it("runs a quick file whole", async () => {
    const w = world({ fileMs: 3000, files: { "a.test.mjs": withNeighbour() } });
    w.port.runs = once;
    await runRepro([w.id], w.port);
    expect(readFileSync(w.seen, "utf8")).toContain("neighbour");
    expect(w.results()[0]).not.toHaveProperty("alone");
    expect(w.out[0]).not.toContain("target test");
  });

  it("singles out a nested target whose name holds regular expression characters", async () => {
    const test = withNeighbour('describe("app (one) [mac]", () => it("curate() is skipped > twice?", () => {}));');
    const w = world({ fileMs: SLOW, name: "app (one) [mac] > curate() is skipped > twice?", files: { "a.test.mjs": test } });
    w.port.runs = once;
    await runRepro([w.id], w.port);
    expect(w.results()[0]).toMatchObject({ alone: true, modes: { plain: { errors: 0 } } });
    expect(existsSync(w.seen)).toBe(false);
  });

  it("runs the whole file when the name pattern would also match another test", async () => {
    const test = withNeighbour('describe("a b", () => it("c", () => {}));\ndescribe("a", () => describe("b", () => it("c", () => {})));');
    const w = world({ fileMs: SLOW, name: "a b > c", files: { "a.test.mjs": test } });
    w.port.runs = once;
    await runRepro([w.id], w.port);
    expect(readFileSync(w.seen, "utf8")).toContain("neighbour");
    expect(w.results()[0]).not.toHaveProperty("alone");
    expect(w.out[0]).toContain("does not single it out");
  });

  it("counts a target that did not run alone as an error, never a pass", async () => {
    const w = world({ fileMs: SLOW, files: { "a.test.mjs": withNeighbour('it("loads in time", (c) => c.skip());') } });
    w.port.runs = once;
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("did not run") });
    expect(w.results()[0]).toMatchObject({ alone: true, modes: { plain: { errors: 1, failures: 0 } } });
  });

  it("stops at once when the required passes cannot fit, judged from real runs of the test alone", async () => {
    const w = world({ fileMs: SLOW, files: { "a.test.mjs": withNeighbour() } });
    w.port.runs = { plain: 20, load: 0, delay: 0 };
    // A million runs of even 1 ms are more than the run's 5 minutes, on any machine.
    w.port.passes = { min: 1_000_000, max: 1_000_000 };
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 124, message: expect.stringMatching(/cannot fit.*test alone.*parked/) });
    expect(w.results()[0]).toMatchObject({ alone: true, complete: false, modes: { plain: { runs: 2 } } });
  });

  it("reports a failed test listing as an error and does not keep it as a choice", async () => {
    const w = world({ fileMs: SLOW, files: { "a.test.mjs": 'throw new Error("cannot collect");\n' } });
    w.port.runs = once;
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/vitest list failed.*cannot collect/s) });
    expect(existsSync(join(w.dir, "repro.json"))).toBe(false);
  });

  it("reports a test listing that wrote no report as an error, though it exited 0", async () => {
    const late = 'import { it } from "vitest";\nPromise.reject(new Error("late"));\nit("loads in time", () => {});\n';
    const w = world({ fileMs: SLOW, files: { "a.test.mjs": late } });
    w.port.runs = once;
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/vitest list failed.*late/s) });
    expect(existsSync(join(w.dir, "repro.json"))).toBe(false);
  });

  it("judges a console test by its node:test result", async () => {
    const consoleTest = `import { test } from "node:test";\nimport assert from "node:assert";\ntest("opens", () => assert.equal(1, 2));\ntest("other", () => {});\n`;
    const w = world({ name: "opens", files: { "apps/console/package.json": '{"type":"module"}', "apps/console/src/a.test.ts": consoleTest } });
    const tsx = createRequire(join(process.cwd(), "apps/console/package.json")).resolve("tsx/package.json");
    symlinkSync(dirname(tsx), join(repo, "node_modules", "tsx"));
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    expect(await runRepro([w.id], w.port)).toBe(0);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, failures: 2 });
  });
});

describe("ci flake load", () => {
  it("has reaped every burner once stop resolves: running, already exited, never spawned, stopped twice", async () => {
    const unreaped = (): string => spawnSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" }).stdout.trim();
    const running = startLoad({ burners: 2, nice: 10 }, 20_000);
    await running();
    expect(unreaped()).toBe("");
    await running();
    const exited = startLoad({ burners: 1, nice: 10 }, 0);
    while (burners()) await new Promise((r) => setTimeout(r, 20));
    await exited();
    expect(unreaped()).toBe("");
    const node = process.execPath;
    process.execPath = join(root, "no-node");
    const unspawned = startLoad({ burners: 1, nice: 10 }, 20_000);
    process.execPath = node;
    await unspawned();
  });
});

/** The runs are not real: each takes the given time on a clock only they move, so the machine's speed decides nothing. */
describe("ci flake repro, early stop", () => {
  type Run = number | { ms: number; outcome: "fail" | "timeout"; killed?: boolean };
  const MINUTE = 60_000;

  /** A run with 5 minutes, of a flake that needs 20 passes: 15 s a pass is the most that fits. */
  function timed(o: Parameters<typeof world>[0] = { fileMs: 3000 }) {
    const w = world(o);
    const { createdAt } = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { createdAt: string };
    const clock = { now: Date.parse(createdAt) };
    let script: Run[] = [];
    w.port.now = () => new Date(clock.now);
    w.port.passes = { min: 20, max: 20 };
    w.port.runOnce = async () => {
      const next = script.shift()!;
      const run = typeof next === "number" ? { ms: next, outcome: "pass" as const } : next;
      clock.now += run.ms;
      return { killed: false, ...run };
    };
    const repro = async (plain: Run[], load: Run[] = [], delay: Run[] = []) => {
      w.port.runs = { plain: plain.length, load: load.length, delay: delay.length };
      script = [...delay, ...plain, ...load];
      return (await runRepro([w.id, ...(delay.length ? DELAY : [])], w.port).catch((err: unknown) => err)) as number | { exitCode: number; message: string };
    };
    return { ...w, clock, repro };
  }

  it("parks when the passes cannot fit in a whole run", async () => {
    const w = timed();
    expect(await w.repro([16_000, 16_000, 16_000])).toMatchObject({ exitCode: 124, message: expect.stringMatching(/cannot fit.*parked/) });
    expect(w.results()[0]).toMatchObject({ complete: false, modes: { plain: { runs: 2 } } });
  });

  it("ends as out of time, not parked, when the passes only no longer fit tonight", async () => {
    const w = timed();
    w.clock.now += 3 * MINUTE;
    const err = await w.repro([10_000, 10_000]);
    expect(err).toMatchObject({ exitCode: 124, message: expect.stringMatching(/no longer fit in the time left tonight.*Finish as failed/) });
    expect((err as { message: string }).message).not.toMatch(/parked|another night/);
  });

  it("does not park for slower runs under load", async () => {
    const w = timed();
    expect(await w.repro([1000, 1000], [20_000, 20_000, 20_000])).toBe(3);
  });

  it("does not park a late second delay attempt", async () => {
    const w = timed();
    await w.repro([1000, 1000], [], [1000]);
    w.clock.now += 3 * MINUTE;
    expect(await w.repro([], [], [20_000, 20_000, 20_000])).toBe(3);
    expect(w.results()[1]).toMatchObject({ complete: true, modes: { delay: { runs: 3 } } });
  });

  it("does not park for one slow first run", async () => {
    const w = timed();
    expect(await w.repro([20_000, 1000, 1000])).toBe(3);
  });

  it("parks a test that was stopped at its limit twice without ever passing", async () => {
    const w = timed();
    const hung = { ms: 2 * MINUTE, outcome: "timeout" as const, killed: true };
    expect(await w.repro([hung, hung])).toMatchObject({ exitCode: 124, message: expect.stringContaining("parked") });
  });

  it("does not park when CI's time for the file is unknown", async () => {
    const w = timed({});
    const err = await w.repro([20_000, 20_000]);
    expect(err).toMatchObject({ exitCode: 124, message: expect.stringContaining("Finish as failed") });
  });

  it("does not take slow failures for the time a pass needs", async () => {
    const w = timed();
    const slow = { ms: MINUTE, outcome: "fail" as const };
    expect(await w.repro([slow, slow, slow])).toBe(0);
  });

  it("exits 124 at the deadline and keeps what ran until then", async () => {
    const w = timed();
    w.port.passes = { min: 1, max: 1 };
    expect(await w.repro(Array<Run>(10).fill(MINUTE))).toMatchObject({ exitCode: 124 });
    expect(w.results()[0]).toMatchObject({ complete: false, modes: { plain: { runs: 5, failures: 0 } } });
  });
});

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

  it("needs --before once the fix changed the delayed line, and records the move", async () => {
    const w = world();
    w.port.runs = { plain: 0, load: 0, delay: 2 };
    await runRepro([w.id, ...DELAY], w.port);
    w.write("a.test.mjs", AWAITED);
    w.write("lib.mjs", LIB.replace('box.value = "ready";', 'box.value = ["ready"][0];'));
    await expect(runProve([w.id], w.port)).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("--before") });
    expect(await runProve([w.id, "--before", 'box.value = ["ready"][0];'], w.port)).toBe(0);
    expect(readProof(w.dir)!.condition).toMatchObject({
      delay: { before: 'box.value = ["ready"][0];', ms: 900 },
      delayMoved: { file: "lib.mjs", before: 'box.value = "ready";' },
    });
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

/** The run history files: model labels kept out of `<id>.runs.json` (an older hub reads it strictly), and a tolerant load (work-wolfpack-YT76wB2). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { LoopRun } from "@wolfpack/protocol";
import { createLoopRunStore } from "./loop-runs.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "loop-runs-"));
  dirs.push(d);
  return d;
};
const large = { provider: "acme", id: "large-1" };
const small = { provider: "acme", id: "small-1" };
const run = (runId: string, extra: Partial<LoopRun> = {}): LoopRun => ({ runId, wolf: "alpha", status: "ok", ...extra });
const file = (dir: string, name: string) => join(dir, `w-1.${name}.json`);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown;

it("keeps the models out of runs.json and joins them back on a fresh read", async () => {
  const dir = tmp();
  const store = createLoopRunStore(dir);
  await store.put("w-1", run("r1", { model: small, fallbackFrom: large }));
  await store.put("w-1", run("r2", { model: large }));
  expect(readJson(file(dir, "runs"))).toEqual([run("r2"), run("r1")]);
  expect(createLoopRunStore(dir).list("w-1")).toEqual([run("r2", { model: large }), run("r1", { model: small, fallbackFrom: large })]);
});

it("keeps older labels and shows new runs after an older hub rewrote runs.json", async () => {
  const dir = tmp();
  await createLoopRunStore(dir).put("w-1", run("r1", { model: large }));
  writeFileSync(file(dir, "runs"), JSON.stringify([run("r2"), run("r1")]));
  const store = createLoopRunStore(dir);
  expect(store.list("w-1")).toEqual([run("r2"), run("r1", { model: large })]);
});

it("loses only the labels when the label file is missing or corrupt", async () => {
  const dir = tmp();
  await createLoopRunStore(dir).put("w-1", run("r1", { model: large }));
  writeFileSync(file(dir, "run-models"), "{not json");
  expect(createLoopRunStore(dir).list("w-1")).toEqual([run("r1")]);
  rmSync(file(dir, "run-models"));
  expect(createLoopRunStore(dir).list("w-1")).toEqual([run("r1")]);
});

it("drops the label of a run that fell out of the kept history", async () => {
  const dir = tmp();
  const store = createLoopRunStore(dir);
  for (let i = 0; i < 61; i++) await store.put("w-1", run(`r${i}`, { model: large }));
  const labels = Object.keys(readJson(file(dir, "run-models")) as object);
  expect(labels).toHaveLength(60);
  expect(labels).not.toContain("r0");
});

it("keeps the rest of the history when one entry is unreadable or has a field it does not know", async () => {
  const dir = tmp();
  writeFileSync(file(dir, "runs"), JSON.stringify([{ ...run("r3"), later: 1 }, { runId: "r2", wolf: "alpha", status: "paused" }, run("r1")]));
  const store = createLoopRunStore(dir);
  await store.put("w-1", run("r4"));
  expect(createLoopRunStore(dir).list("w-1")).toEqual([run("r4"), run("r3"), run("r1")]);
});

/** Golden bytes of the work observations store: the on-disk format and mode stay as written by the first version (work-wolfpack-Xh0dUUm). */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkObservationStore } from "./work-observations.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-wobs-"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
const ob = (id: string) => ({ id, tag: "decision", text: `t-${id}` }) as never;

describe("work observations store on disk", () => {
  it("writes compact JSON with the default file mode and no temp file left", async () => {
    const s = createWorkObservationStore({ dir: join(dir, "obs") });
    await s.add("work-x-1", [ob("a")], 3);
    const f = join(dir, "obs", "work-x-1.json");
    expect(readFileSync(f, "utf8")).toBe('{"v":1,"observations":[{"id":"a","tag":"decision","text":"t-a"}],"pending":3}');
    expect(statSync(f).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(readdirSync(join(dir, "obs"))).toEqual(["work-x-1.json"]);
  });

  it("loads a hand-written file without v or pending", async () => {
    writeFileSync(join(dir, "w.json"), '{"observations":[{"id":"z","tag":"x","text":"old"}]}');
    const r = await createWorkObservationStore({ dir }).read("w");
    expect(r).toEqual({ observations: [{ id: "z", tag: "x", text: "old" }], pending: null });
  });

  it("reads a missing pool as empty, moves a damaged one aside, and clear removes the file", async () => {
    const s = createWorkObservationStore({ dir });
    expect(await s.read("none")).toEqual({ observations: [], pending: null });
    writeFileSync(join(dir, "bad.json"), "{nope");
    expect(await s.read("bad")).toEqual({ observations: [], pending: null });
    const names = readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^bad\.json\.corrupt-\d+$/);
    expect(readFileSync(join(dir, names[0]!), "utf8")).toBe("{nope");
    await s.add("w", [ob("a")]);
    await s.clear("w");
    await s.clear("w");
    expect(readdirSync(dir)).toEqual([names[0]]);
  });
});

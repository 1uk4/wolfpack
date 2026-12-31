import { existsSync, lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setup from "../vitest.global-setup";

const DEAD = 999999999;
const root = mkdtempSync(join(tmpdir(), "tt-"));
const make = (name: string, daysOld: number) => {
  const dir = join(root, name);
  mkdirSync(dir);
  const then = new Date(Date.now() - daysOld * 86_400_000);
  utimesSync(dir, then, then);
  return dir;
};

describe("test run temp folder", () => {
  beforeEach(() => void mkdirSync(root, { recursive: true }));
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("removes its own folder when the process exits without teardown, before other exit listeners", () => {
    for (const k of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(k, root);
    const others = process.listeners("exit");

    const teardown = setup();
    const own = tmpdir();
    const [first, ...rest] = process.listeners("exit");
    expect(rest).toEqual(others);
    (first as () => void)();
    expect(existsSync(own)).toBe(false);

    teardown?.();
    expect(process.listeners("exit")).toEqual(others);
  });

  it("removes only old folders of dead runs, and its own at the end", () => {
    const dead = make(`wpt-${DEAD}-aaaaaa`, 2);
    const kept = [make(`wpt-${process.ppid}-bbbbbb`, 2), make(`wpt-${DEAD}-cccccc`, 0), make(`wpt-${DEAD}-cccccc-copy`, 2), make("someone-else", 2)];
    const target = make("target", 2);
    writeFileSync(join(target, "file"), "x");
    utimesSync(target, new Date(0), new Date(0));
    const link = join(root, `wpt-${DEAD}-dddddd`);
    symlinkSync(target, link);
    lutimesSync(link, new Date(0), new Date(0));
    kept.push(link, join(target, "file"));
    vi.stubEnv("TMPDIR", root);
    vi.stubEnv("TMP", root);
    vi.stubEnv("TEMP", root);

    const teardown = setup();
    const own = tmpdir();
    expect(dirname(own)).toBe(root);
    expect(basename(own)).toMatch(new RegExp(`^wpt-${process.pid}-`));
    expect(existsSync(dead)).toBe(false);
    expect(kept.filter(existsSync)).toEqual(kept);

    teardown?.();
    expect(existsSync(own)).toBe(false);
    expect(tmpdir()).toBe(root);
    expect(kept.filter(existsSync)).toEqual(kept);
  });
});

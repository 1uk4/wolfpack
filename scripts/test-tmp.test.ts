import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("removes only old folders of dead runs, and its own at the end", () => {
    const dead = make(`wpt-${DEAD}-aaaaaa`, 2);
    const kept = [make(`wpt-${process.ppid}-bbbbbb`, 2), make(`wpt-${DEAD}-cccccc`, 0), make(`wpt-${DEAD}-cccccc-copy`, 2), make("someone-else", 2)];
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

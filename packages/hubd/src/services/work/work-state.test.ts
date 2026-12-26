/** The cached work ledger fold sees every append and a missing ledger (work-wolfpack-Xh0dUUm). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendWorkLedger, createWork } from "@wolfpack/kb-store/client";
import { hubRoots } from "../../ports/layout.js";
import { cachedWorkState } from "./work-state.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-workstate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("cachedWorkState", () => {
  it("is empty without a ledger, then sees an append on the next read", () => {
    const roots = hubRoots(dir);
    expect(cachedWorkState(roots).size).toBe(0);
    const a = createWork(roots, { kind: "feature", domain: "wolfpack", title: "One", assignee: "howler" });
    expect([...cachedWorkState(roots).keys()]).toEqual([a.id]);
    const first = cachedWorkState(roots);
    expect(cachedWorkState(roots)).toBe(first); // unchanged ledger: the cached fold
    appendWorkLedger(roots, [{ type: "work.noted", id: a.id, at: "2026-10-29 10:02", text: "n" } as never]);
    expect(cachedWorkState(roots)).not.toBe(first);
  });
});

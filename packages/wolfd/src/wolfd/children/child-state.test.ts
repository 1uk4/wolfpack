import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChildSet } from "./child-state.js";
import { childThreadStore } from "./store/child-threads-store.js";
import type { ChildRecord } from "./store/subagent-store.js";

const record: ChildRecord = {
  id: "w/sub-1",
  conversationId: "41",
  ownerTaskId: "",
  parentThreadId: "w/home",
  agent: "tester",
  name: "alpha",
  brief: "b",
  tier: "smart",
  cwd: "",
  isolation: "none",
  state: "running",
  startedAt: "2026-12-01T10:00:00.000Z",
  runStartedAt: "2026-12-01T10:00:00.000Z",
  tokens: 0,
  outbox: [],
};

let den = "";
let writes = 0;
let diskFull = false;
let errors: unknown[] = [];
let set: ChildSet;
const onDisk = () => childThreadStore(den).load()[0]!;
const respond = (tokens: number) => {
  set.get("w/sub-1")!.tokens += tokens;
  set.persistSoon();
};

beforeEach(() => {
  vi.useFakeTimers();
  den = mkdtempSync(join(tmpdir(), "child-set-"));
  childThreadStore(den).save([record]);
  writes = 0;
  diskFull = false;
  errors = [];
  const store = childThreadStore(den);
  set = new ChildSet(
    {
      load: store.load,
      save: (all) => {
        if (diskFull) {
          diskFull = false;
          throw new Error("ENOSPC");
        }
        writes++;
        store.save(all);
      },
    },
    (e) => errors.push(e),
  );
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(den, { recursive: true, force: true });
});

it("writes a burst of token updates once, a few seconds later, with the total", () => {
  for (let i = 0; i < 50; i++) respond(10);
  expect(writes).toBe(0);
  vi.advanceTimersByTime(5_000);
  expect(writes).toBe(1);
  expect(onDisk().tokens).toBe(500);
});

it("writes a state change at once, tokens included, and does not write them again", () => {
  respond(10);
  set.get("w/sub-1")!.state = "done";
  set.persist();
  expect(onDisk()).toMatchObject({ state: "done", tokens: 10 });
  vi.advanceTimersByTime(60_000);
  expect(writes).toBe(1);
});

it("keeps writing while responses arrive faster than the wait", () => {
  for (let i = 0; i < 10; i++) {
    respond(1);
    vi.advanceTimersByTime(1_000);
  }
  expect(writes).toBeGreaterThanOrEqual(3);
  expect(onDisk().tokens).toBeGreaterThanOrEqual(9);
});

it("writes the tokens on close when the earlier write of them failed", () => {
  respond(10);
  diskFull = true;
  vi.advanceTimersByTime(5_000);
  expect(errors).toHaveLength(1);
  expect(onDisk().tokens).toBe(0);
  set.close();
  expect(onDisk().tokens).toBe(10);
});

it("writes pending tokens on close and nothing from a timer or a response after it", () => {
  respond(10);
  set.close();
  expect(onDisk().tokens).toBe(10);
  childThreadStore(den).save([{ ...record, name: "successor" }]);
  respond(10);
  vi.advanceTimersByTime(60_000);
  expect(writes).toBe(1);
  expect(onDisk().name).toBe("successor");
});

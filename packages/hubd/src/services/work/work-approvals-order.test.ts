import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWork } from "@wolfpack/kb-store/client";
import { hubRoots } from "../../ports/layout.js";
import { createApprovalStore } from "./work-approvals.js";

// The order in which the process touched the disk: lane-dir fsyncs and ledger appends. A seam at node:fs, because the order IS the behaviour.
const trace = vi.hoisted(() => ({ events: [] as string[], fds: new Map<number, string>() }));
vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return {
    ...actual,
    openSync: ((...a: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...a);
      if (a[1] === "r") trace.fds.set(fd, String(a[0])); // a directory is opened read-only to be fsynced
      return fd;
    }) as typeof actual.openSync,
    fsyncSync: ((fd: number) => {
      const p = trace.fds.get(fd);
      if (p && /contributions/.test(p)) trace.events.push("lane-fsync");
      return actual.fsyncSync(fd);
    }) as typeof actual.fsyncSync,
    appendFileSync: ((...a: Parameters<typeof actual.appendFileSync>) => {
      if (String(a[1]).includes('"work.graduated"')) trace.events.push("graduated-append");
      return actual.appendFileSync(...a);
    }) as typeof actual.appendFileSync,
  };
});

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
  trace.events.length = 0;
});

describe("graduation durability order", () => {
  it("the contribution lane is fsynced before the work ledger records the item as graduated", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-apprord-"));
    tmp.push(dataDir);
    const roots = hubRoots(dataDir);
    const store = createApprovalStore({ roots, dataDir, now: () => new Date("2026-12-01T10:00:00.000Z"), knownWolf: () => true });
    const f = createWork(roots, { kind: "feature", domain: "acme", title: "F", assignee: "ranger" }).id;
    const preview = { contributions: [{ id: "t1", title: "T", summary: "s", body: "Body one", initiative: false, history: [] }] };
    const req = store.create(f, { kind: "graduate", preview } as never, { wolf: "ranger" });
    trace.events.length = 0;
    store.approve(req.id, { actor: "owner", device: "dev", via: "console" } as never);
    const g = trace.events.indexOf("graduated-append");
    expect(g).toBeGreaterThan(-1);
    expect(trace.events.indexOf("lane-fsync")).toBeGreaterThan(-1);
    expect(trace.events.indexOf("lane-fsync")).toBeLessThan(g);
  });
});

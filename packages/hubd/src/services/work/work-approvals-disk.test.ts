import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWork, loadWorkState, readWorkLedger } from "@wolfpack/kb-store/client";
import { hubRoots } from "../../ports/layout.js";
import { approvalsFile, createApprovalStore } from "./work-approvals.js";

const tmp: string[] = [];
afterEach(() => { while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true }); });
const rig = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-apprdisk-"));
  tmp.push(dataDir);
  const roots = hubRoots(dataDir);
  const store = createApprovalStore({ roots, dataDir, now: () => new Date("2026-12-01T10:00:00.000Z"), knownWolf: () => true });
  return { dataDir, roots, store, file: approvalsFile(dataDir) };
};

describe("approvals store on disk", () => {
  it("writes one JSON file, indent 1, mode 0600, no tmp left behind", () => {
    const { dataDir, roots, store, file } = rig();
    const w = createWork(roots, { kind: "task", domain: "acme", title: "t", assignee: "ranger" }).id;
    const r = store.create(w, { kind: "archive" } as never, { wolf: "ranger" });
    expect(readFileSync(file, "utf8")).toBe(
      `{\n "requests": [\n  {\n   "id": "${r.id}",\n   "workId": "${w}",\n   "kind": "archive",\n   "requestedBy": {\n    "wolf": "ranger"\n   },\n   "requestedAt": "2026-12-01T10:00:00.000Z",\n   "preview": null,\n   "target": null,\n   "status": "pending"\n  }\n ]\n}`,
    );
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dataDir, "link"))).toEqual(["work-approvals.json"]);
  });

  it("a hand-written file loads, and a missing file lists empty", () => {
    const { dataDir, store, file } = rig();
    expect(store.list()).toEqual([]);
    mkdirSync(join(dataDir, "link"), { recursive: true });
    const req = { id: "req-00000001", workId: "work-acme-zzzzzzz", kind: "archive", requestedBy: { wolf: "ranger" }, requestedAt: "2026-11-01T00:00:00.000Z", preview: null, target: null, status: "pending" };
    writeFileSync(file, JSON.stringify({ requests: [req] }));
    expect(store.list()).toEqual([req]);
    writeFileSync(file, "{}");
    expect(store.list()).toEqual([]);
  });

  it("a corrupt file throws on read (as today) and is left untouched", () => {
    const { dataDir, store, file } = rig();
    mkdirSync(join(dataDir, "link"), { recursive: true });
    writeFileSync(file, '{"requests": [');
    expect(() => store.list()).toThrow(SyntaxError);
    expect(readFileSync(file, "utf8")).toBe('{"requests": [');
    chmodSync(file, 0o600);
  });

  it("approving a graduation archives the children first and the feature last, one work.archived each, in one ledger write", () => {
    const { roots, store } = rig();
    const f = createWork(roots, { kind: "feature", domain: "acme", title: "F", assignee: "ranger" }).id;
    const kids = [1, 2, 3].map((n) => createWork(roots, { kind: "task", domain: "acme", title: `c${n}`, assignee: "ranger", partOf: f }).id);
    const preview = { contributions: [{ id: "t1", title: "T", summary: "s", body: "Body one", initiative: false, history: [] }] };
    const req = store.create(f, { kind: "graduate", preview } as never, { wolf: "ranger" });
    store.approve(req.id, { actor: "owner", device: "dev", via: "console" } as never);
    const events = readWorkLedger(roots);
    const archived = events.filter((e) => e.type === "work.archived");
    expect(archived.map((e) => e.id)).toEqual([...kids, f]);
    expect(new Set(archived.map((e) => e.w)).size).toBe(1); // one write: all archives share one write id
    expect(events.filter((e) => e.type === "work.graduated").map((e) => e.id)).toEqual([f]);
    const state = loadWorkState(roots);
    for (const id of [f, ...kids]) expect(state.get(id as never)?.archived).toBe(true);
  });
});

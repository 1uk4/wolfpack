/** A small fixture ledger for tests: one feature with two tasks, a graduated task, written through kb work-ops. */
import { appendWorkLedger, createWork, commitWorkItem, loadWorkState } from "@wolfpack/kb-store/client";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { hubRoots, packFile } from "../ports/layout.js";

export const FIXTURE_DOMAIN = "wolfpack";

export function seedFixture(dataDir: string): { feature: { id: string; title: string; kind: string }; tasks: string[]; graduated: string } {
  const roots = hubRoots(dataDir);
  const f = createWork(roots, { kind: "feature", domain: FIXTURE_DOMAIN, title: "Hub fixture feature", assignee: "howler" });
  const t1 = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "First task", assignee: "howler", partOf: f.id, successCriteria: "it works" });
  const t2 = createWork(roots, {
    kind: "task",
    domain: FIXTURE_DOMAIN,
    title: "Second task",
    assignee: "howler",
    partOf: f.id,
    successCriteria: "it also works",
  });
  const t3 = createWork(roots, {
    kind: "task",
    domain: FIXTURE_DOMAIN,
    title: "Graduated task",
    assignee: "howler",
    partOf: f.id,
    successCriteria: "done long ago",
  });
  appendWorkLedger(roots, [{ type: "work.graduated", id: t3.id, at: "2026-09-30T10:00:00.000Z" }]);
  const item = loadWorkState(roots).get(f.id)!;
  commitWorkItem(roots, item, "## Plan\n\nBuild it.\n\n## Record\n\nDecided things.\n");
  return { feature: { id: f.id, title: item.title, kind: item.kind }, tasks: [t1.id, t2.id], graduated: t3.id };
}

/**
 * Write `<dataDir>/pack/pack.yaml` declaring `workspaces` (the KB domains the hub accepts). Keeps any other pack content already on disk
 * (only `workspaces` is replaced). For tests that set up a hub data dir by hand; a running hub reads it at start.
 */
export function writeTestPack(dataDir: string, workspaces: Record<string, { label?: string; description?: string; color?: string; created?: string }>): void {
  const file = packFile(dataDir);
  const cur = existsSync(file)
    ? (parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : { version: 1, revision: 0, pack: { id: "test", name: "test", owner: "owner" } };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, stringify({ ...cur, workspaces }));
}

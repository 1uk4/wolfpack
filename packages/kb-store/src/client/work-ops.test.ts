import { describe, it, expect, beforeEach } from "vitest";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { workLedgerFile, type KbRoots } from "../shared/index.js";
import {
  createWork,
  stageWork,
  assignWork,
  linkWork,
  setCriteria,
  retitleWork,
  deleteWork,
  queryWork,
  getWorkTree,
  moveWork,
  unlinkWork,
  graduateWork,
  setStanding,
  archiveWork,
  migrateArchivedStages,
  setLoop,
  recordLoopRun,
  scheduleWork,
} from "./work-ops.js";
import { loadWorkState, readWorkLedger, resolveWorkItem, commitWorkItem } from "./work-store.js";

function makeRoots(): KbRoots {
  const base = mkdtempSync(join(tmpdir(), "kb-ops-test-"));
  return {
    kbBase: join(base, "base"),
    opsRoot: join(base, "ops"),
    denLocal: join(base, "den"),
  };
}

describe("work-ops", () => {
  let roots: KbRoots;
  beforeEach(() => {
    roots = makeRoots();
  });

  describe("archived flag (F6-11)", () => {
    const mk = (stage: "plan" | "shipped" = "shipped") => createWork(roots, { kind: "feature", domain: "acme", title: "alpha", assignee: "owner", stage }).item;

    it("archiveWork sets the flag and keeps the stage; archiving twice writes nothing", () => {
      const f = mk();
      const first = archiveWork(roots, f.id);
      expect(first.item).toMatchObject({ archived: true, stage: "shipped" });
      expect(first.event).toMatchObject({ type: "work.archived" });
      expect(archiveWork(roots, f.id).event).toBeNull();
      // the returned item is the caller's own: mutating it must not leak into the shared fold (frozen items under test would throw)
      first.item.title = "mutated";
      first.item.dependsOn.push("work-acme-Zz00000" as never);
      expect(loadWorkState(roots).get(f.id)!.title).toBe("alpha");
      expect(loadWorkState(roots).get(f.id)!.dependsOn).toEqual([]);
      const again = archiveWork(roots, f.id).item;
      again.title = "mutated2";
      expect(loadWorkState(roots).get(f.id)!.title).toBe("alpha");
      expect(readFileSync(resolveWorkItem(roots, "acme", f.id)!.filePath, "utf-8")).toContain("archived: true");
      expect(resolveWorkItem(roots, "acme", f.id)!.item.archived).toBe(true);
    });

    it("stageWork refuses archived: it is not a stage", () => {
      const f = mk();
      expect(() => stageWork(roots, f.id, "archived")).toThrow(/not a stage/);
    });

    it("migrateArchivedStages rewrites legacy archived stage lines to the flag, keeps the last stage, falls back to shipped, and is idempotent", () => {
      const a = mk("plan");
      stageWork(roots, a.id, "feasibility");
      const b = mk("plan");
      const legacy = (o: object) => appendFileSync(workLedgerFile(roots), JSON.stringify(o) + "\n");
      legacy({ type: "work.staged", id: a.id, at: "2026-11-20 09:00", to: "archived" });
      legacy({
        type: "work.created",
        id: "work-acme-Zzzzzzz",
        at: "2026-11-20 09:00",
        kind: "task",
        domain: "acme",
        title: "ranger",
        assignee: "owner",
        stage: "archived",
      });
      const res = migrateArchivedStages(roots);
      expect(res.migrated.sort()).toEqual([a.id, "work-acme-Zzzzzzz"].sort());
      expect(readFileSync(workLedgerFile(roots), "utf-8")).not.toContain('"archived",');
      const items = loadWorkState(roots);
      expect(items.get(a.id as never)).toMatchObject({ archived: true, stage: "feasibility" });
      expect(items.get("work-acme-Zzzzzzz" as never)).toMatchObject({ archived: true, stage: "shipped" });
      expect(items.get(b.id as never)!.archived).toBeUndefined();
      expect(resolveWorkItem(roots, "acme", a.id)!.item).toMatchObject({ archived: true, stage: "feasibility" });
      const before = readFileSync(workLedgerFile(roots), "utf-8");
      expect(migrateArchivedStages(roots).migrated).toEqual([]);
      expect(readFileSync(workLedgerFile(roots), "utf-8")).toBe(before);
    });

    it("migrateArchivedStages repairs an item file a crash left without the archived flag, on a rerun with a clean ledger", () => {
      const f = mk();
      archiveWork(roots, f.id);
      const file = resolveWorkItem(roots, "acme", f.id)!.filePath;
      writeFileSync(file, readFileSync(file, "utf-8").replace(/^archived: true\n/m, ""));
      expect(resolveWorkItem(roots, "acme", f.id)!.item.archived).toBeFalsy();
      expect(migrateArchivedStages(roots).migrated).toEqual([f.id]);
      expect(resolveWorkItem(roots, "acme", f.id)!.item.archived).toBe(true);
      expect(migrateArchivedStages(roots).migrated).toEqual([]);
    });
  });

  it("createWork produces an item, event, and file", () => {
    const result = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "wire referral codes",
      assignee: "owner",
      area: "marketing",
      successCriteria: "code redeems → credit applied",
    });

    expect(result.id).toMatch(/^work-acme-/);
    expect(result.item.kind).toBe("task");
    expect(result.item.stage).toBe("plan");
    expect(result.item.assignee).toBe("owner");

    // A parentless task stays at the top level: no Inbox container is created.
    expect(readWorkLedger(roots).map((e) => e.type)).toEqual(["work.created"]);
    expect(result.item.partOf).toBeNull();
    expect(loadWorkState(roots).size).toBe(1);
  });

  it("createWork treats a blank partOf as a root item", () => {
    for (const partOf of ["", "  "]) {
      const { item } = createWork(roots, {
        kind: "feature",
        domain: "wolfpack",
        title: `root ${JSON.stringify(partOf)}`,
        assignee: "owner",
        partOf,
      });
      expect(item.partOf).toBeNull();
    }
    expect(loadWorkState(roots).size).toBe(2);
  });

  it("createWork rejects an invalid event without touching the ledger", () => {
    createWork(roots, { kind: "task", domain: "wolfpack", title: "ok", assignee: "owner" });

    expect(() => createWork(roots, { kind: "task", domain: "wolfpack", title: "bad", assignee: "owner", partOf: "not-a-work-id" })).toThrow(
      /parent work item not-a-work-id not found/,
    );
    expect(() => createWork(roots, { kind: "task", domain: "wolfpack", title: "", assignee: "owner" })).toThrow(/title/);

    expect(readWorkLedger(roots)).toHaveLength(1); // only "ok"
  });

  it("stageWork advances the stage", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "test task",
      assignee: "owner",
      successCriteria: "it works",
    });

    const { item } = stageWork(roots, id, "in_build");
    expect(item.stage).toBe("in_build");
  });

  it("stageWork to the current stage records nothing", () => {
    const { id } = createWork(roots, { kind: "task", domain: "wolfpack", title: "t", assignee: "owner", successCriteria: "ok" });
    stageWork(roots, id, "shipped");
    const before = readWorkLedger(roots).length;

    const again = stageWork(roots, id, "shipped");

    expect(again.event).toBeNull();
    expect(again.item.stage).toBe("shipped");
    expect(readWorkLedger(roots)).toHaveLength(before);
  });

  it("stageWork blocks a task without criteria", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "no criteria task",
      assignee: "owner",
    });

    expect(() => stageWork(roots, id, "in_build")).toThrow(/success_criteria/);
  });

  it("stageWork refuses a stage outside the workspace table", () => {
    const { id } = createWork(roots, { kind: "issue", domain: "acme", title: "odd stage", assignee: "owner" });
    expect(() => stageWork(roots, id, "nowhere")).toThrow(/not a stage of this workspace/);
    const note = createWork(roots, { kind: "idea", domain: "acme", title: "just a note", assignee: "owner", stage: "idea" });
    expect(() => stageWork(roots, note.id, "in_build")).toThrow(/cannot be in stage/);
    // the note kind's own table: open at idea, closed at cancelled
    expect(stageWork(roots, note.id, "cancelled").item.stage).toBe("cancelled");
    expect(() => createWork(roots, { kind: "idea", domain: "acme", title: "misfiled", assignee: "owner", stage: "shipped" })).toThrow(/cannot be in stage/);
  });

  it("stageWork lets waiting exit only to the stage it came from, by the owner or the assignee", () => {
    const { id } = createWork(roots, { kind: "issue", domain: "acme", title: "parks", assignee: "ranger" });
    stageWork(roots, id, "in_build");
    expect(stageWork(roots, id, "blocked").item.stage).toBe("blocked");
    expect(() => stageWork(roots, id, "plan", { id: "ranger", owner: false })).toThrow(/can only go back to "in_build"/);
    expect(() => stageWork(roots, id, "in_build", { id: "howler", owner: false })).toThrow(/only the owner or the assignee/);
    expect(stageWork(roots, id, "in_build", { id: "ranger", owner: false }).item.stage).toBe("in_build");
  });

  it("assignWork changes the assignee", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "test",
      assignee: "owner",
    });

    const { item } = assignWork(roots, id, "alpha");
    expect(item.assignee).toBe("alpha");
  });

  it("linkWork refuses links to KB entries", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "test",
      assignee: "owner",
    });

    const before = readWorkLedger(roots).length;
    expect(() => linkWork(roots, id, "references", "kb-acme-aB3xZ9k")).toThrow(/only link to each other/);
    expect(() => linkWork(roots, id, "graduated_to", "kb-acme-aB3xZ9k")).toThrow(/only link to each other/);
    expect(() => unlinkWork(roots, id, "references", "kb-acme-aB3xZ9k")).toThrow(/only link to each other/);
    expect(readWorkLedger(roots)).toHaveLength(before);
  });

  it("graduateWork records the date once and links nothing", () => {
    const { id } = createWork(roots, { kind: "feature", domain: "acme", title: "f", assignee: "owner" });
    const first = graduateWork(roots, id);
    expect(first.item.graduated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(graduateWork(roots, id).event).toBeNull();
    expect(resolveWorkItem(roots, "acme", id)!.item.graduated).toBe(first.item.graduated);
  });

  it("setCriteria updates success criteria", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "test",
      assignee: "owner",
    });

    const { item } = setCriteria(roots, id, "all tests pass");
    expect(item.successCriteria).toBe("all tests pass");
  });

  it("retitleWork changes the title", () => {
    const { id } = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "old title",
      assignee: "owner",
    });

    const { item } = retitleWork(roots, id, "new title");
    expect(item.title).toBe("new title");
  });

  it("queryWork filters by domain and assignee", () => {
    createWork(roots, { kind: "feature", domain: "acme", title: "a", assignee: "owner" });
    createWork(roots, { kind: "feature", domain: "acme", title: "b", assignee: "alpha" });
    createWork(roots, { kind: "feature", domain: "personal", title: "c", assignee: "owner" });

    expect(queryWork(roots, { domain: "acme" })).toHaveLength(2);
    expect(queryWork(roots, { assignee: "owner" })).toHaveLength(2);
    expect(queryWork(roots, { domain: "acme", assignee: "alpha" })).toHaveLength(1);
    expect(queryWork(roots)).toHaveLength(3);
  });

  it("getWorkTree returns the item and its children", () => {
    const parent = createWork(roots, {
      kind: "initiative",
      domain: "acme",
      title: "Q2 launch",
      assignee: "owner",
    });
    createWork(roots, {
      kind: "feature",
      domain: "acme",
      title: "referral program",
      assignee: "owner",
      partOf: parent.id,
    });
    createWork(roots, {
      kind: "task",
      domain: "personal",
      title: "unrelated",
      assignee: "owner",
    });

    const tree = getWorkTree(roots, parent.id);
    expect(tree).toHaveLength(2);
    expect(tree[0].title).toBe("Q2 launch");
  });

  it("deleteWork removes an item and all children", () => {
    const parent = createWork(roots, {
      kind: "initiative",
      domain: "acme",
      title: "Q2 launch",
      assignee: "owner",
    });
    const child = createWork(roots, {
      kind: "feature",
      domain: "acme",
      title: "referral program",
      assignee: "owner",
      partOf: parent.id,
    });
    const unrelated = createWork(roots, {
      kind: "task",
      domain: "acme",
      title: "unrelated",
      assignee: "owner",
    });

    const result = deleteWork(roots, parent.id);

    expect(result.items.map((i) => i.id)).toEqual([parent.id, child.id]);
    expect(loadWorkState(roots).has(parent.id)).toBe(false);
    expect(loadWorkState(roots).has(child.id)).toBe(false);
    expect(loadWorkState(roots).has(unrelated.id)).toBe(true);
    expect(resolveWorkItem(roots, "acme", parent.id)).toBeNull();
    expect(resolveWorkItem(roots, "acme", child.id)).toBeNull();
    expect(readWorkLedger(roots).filter((e) => e.type === "work.deleted")).toHaveLength(2);
  });

  it("throws on unknown work item", () => {
    expect(() => stageWork(roots, "work-acme-NoSuch0", "in_build")).toThrow(/not found/);
  });

  describe("hierarchy", () => {
    const mk = (kind: string, partOf?: string, domain = "wolfpack") =>
      createWork(roots, { kind: kind as any, domain, title: `${kind} ${Math.random()}`, assignee: "owner", partOf }).item;

    it("allows initiative → feature → task, and standalone features", () => {
      const init = mk("initiative");
      const feat = mk("feature", init.id);
      expect(mk("task", feat.id).partOf).toBe(feat.id);
      expect(mk("issue", feat.id).partOf).toBe(feat.id);
      expect(mk("spike", mk("feature").id).kind).toBe("spike");
      expect(mk("idea").partOf).toBeNull();
    });

    it("rejects tasks under tasks, and parents for initiatives/ideas", () => {
      const init = mk("initiative");
      const feat = mk("feature", init.id);
      const task = mk("task", feat.id);
      const before = readWorkLedger(roots).length;

      expect(() => mk("task", task.id)).toThrow(/only sit under a feature/);
      expect(() => mk("feature", feat.id)).toThrow(/only sit under an initiative/);
      expect(() => mk("initiative", init.id)).toThrow(/cannot have a parent/);
      expect(() => mk("idea", feat.id)).toThrow(/cannot have a parent/);
      expect(() => mk("task", mk("feature", undefined, "acme").id)).toThrow(/domain/);
      expect(readWorkLedger(roots)).toHaveLength(before + 1); // only the acme feature
    });
  });

  it("regenerates the .md frontmatter from the ledger; a hand-edited file is never read back as input", () => {
    const { id, item } = createWork(roots, { kind: "task", domain: "acme", title: "alpha", assignee: "owner" });
    const file = resolveWorkItem(roots, "acme", id)!.filePath;
    writeFileSync(
      file,
      readFileSync(file, "utf-8")
        .replace('title: "alpha"', 'title: "tampered"')
        .replace("stage: plan", "stage: shipped")
        .replace("assignee: owner", "assignee: mallory"),
    );
    expect(loadWorkState(roots).get(id)).toMatchObject({ title: "alpha", stage: item.stage, assignee: "owner" });
    assignWork(roots, id, "alpha");
    const text = readFileSync(file, "utf-8");
    expect(text).toContain('title: "alpha"');
    expect(text).toContain(`stage: ${item.stage}`);
    expect(text).toContain("assignee: alpha");
    expect(text).not.toContain("tampered");
  });

  describe("inbox", () => {
    it("is the null-parent items: no container is ever created", () => {
      const items = [
        createWork(roots, { kind: "task", domain: "wolfpack", title: "a", assignee: "owner" }).item,
        createWork(roots, { kind: "spike", domain: "wolfpack", title: "b", assignee: "owner" }).item,
        createWork(roots, { kind: "issue", domain: "personal", title: "c", assignee: "owner" }).item,
      ];
      expect(items.map((i) => i.partOf)).toEqual([null, null, null]);
      expect(loadWorkState(roots).size).toBe(3);
    });
  });

  describe("standing", () => {
    it("is set on create or toggled later, survives a reload, and is written to the file", () => {
      const fit = createWork(roots, { kind: "initiative", domain: "personal", title: "Fitness", assignee: "owner", standing: true }).item;
      expect(fit.standing).toBe(true);
      const plan = createWork(roots, { kind: "initiative", domain: "personal", title: "Planning", assignee: "owner" }).item;
      expect(plan.standing).toBe(false);

      expect(setStanding(roots, plan.id, true).item.standing).toBe(true);
      expect(setStanding(roots, fit.id, false).item.standing).toBe(false);
      expect(loadWorkState(roots).get(plan.id)!.standing).toBe(true);
      expect(resolveWorkItem(roots, "personal", plan.id)!.item.standing).toBe(true);
    });

    it("only applies to initiatives", () => {
      const f = createWork(roots, { kind: "feature", domain: "personal", title: "Week 43", assignee: "owner" }).item;
      expect(() => setStanding(roots, f.id, true)).toThrow(/only an initiative/);
      expect(() => createWork(roots, { kind: "feature", domain: "personal", title: "x", assignee: "owner", standing: true })).toThrow(/only an initiative/);
    });
  });

  describe("closed parents", () => {
    const mk = (kind: "feature" | "task", title: string) => createWork(roots, { kind, domain: "wolfpack", title, assignee: "owner" }).item;

    it("refuses to create under a graduated feature, naming the parent and why", () => {
      const feat = mk("feature", "Floating bar");
      graduateWork(roots, feat.id);
      const make = () => createWork(roots, { kind: "task", domain: "wolfpack", title: "late", assignee: "owner", partOf: feat.id });
      expect(make).toThrow(/has graduated \(\d{4}-\d{2}-\d{2}\); file this under an open feature or at the top level/);
      expect(make).toThrow(feat.id);
      try {
        make();
      } catch (e) {
        expect((e as { code?: string }).code).toBe("parent_closed");
      }
    });

    it("refuses to create under an archived feature", () => {
      const feat = mk("feature", "Old");
      archiveWork(roots, feat.id);
      expect(() => createWork(roots, { kind: "task", domain: "wolfpack", title: "late", assignee: "owner", partOf: feat.id })).toThrow(/is archived/);
    });

    it("refuses to move under a graduated feature", () => {
      const feat = mk("feature", "Done");
      const task = mk("task", "t");
      graduateWork(roots, feat.id);
      expect(() => moveWork(roots, task.id, feat.id)).toThrow(/has graduated/);
    });

    it("still allows an open parent and un-parenting", () => {
      const feat = mk("feature", "Open");
      const t = createWork(roots, { kind: "task", domain: "wolfpack", title: "a", assignee: "owner", partOf: feat.id }).item;
      expect(t.partOf).toBe(feat.id);
      expect(moveWork(roots, t.id, null).item.partOf).toBeNull();
      const spike = createWork(roots, { kind: "feature", domain: "wolfpack", title: "g", assignee: "owner" }).item;
      expect(moveWork(roots, spike.id, null).item.partOf).toBeNull();
    });
  });

  describe("moveWork", () => {
    it("re-parents a task, keeps its body, and records one event", () => {
      const feat = createWork(roots, { kind: "feature", domain: "wolfpack", title: "f", assignee: "owner" }).item;
      const task = createWork(roots, { kind: "task", domain: "wolfpack", title: "t", assignee: "owner" }).item;
      commitWorkItem(roots, task, "## Plan\nkeep me");

      const { item } = moveWork(roots, task.id, feat.id);

      expect(item.partOf).toBe(feat.id);
      expect(resolveWorkItem(roots, "wolfpack", task.id)?.body).toContain("keep me");
      expect(readWorkLedger(roots).at(-1)).toMatchObject({ type: "work.moved", partOf: feat.id });
      expect(moveWork(roots, task.id, feat.id).event).toBeNull(); // already there
    });

    it("validates the target", () => {
      const init = createWork(roots, { kind: "initiative", domain: "wolfpack", title: "i", assignee: "owner" }).item;
      const task = createWork(roots, { kind: "task", domain: "wolfpack", title: "t", assignee: "owner" }).item;
      const before = readWorkLedger(roots).length;

      expect(() => moveWork(roots, task.id, "work-wolfpack-Nope000")).toThrow(/not found/);
      expect(readWorkLedger(roots)).toHaveLength(before);
      void init;
    });

    it("moves a feature under an initiative and back to standalone", () => {
      const init = createWork(roots, { kind: "initiative", domain: "wolfpack", title: "i", assignee: "owner" }).item;
      const feat = createWork(roots, { kind: "feature", domain: "wolfpack", title: "f", assignee: "owner" }).item;
      expect(moveWork(roots, feat.id, init.id).item.partOf).toBe(init.id);
      expect(moveWork(roots, feat.id, null).item.partOf).toBeNull();
    });
  });

  describe("dependencies", () => {
    const mk = (kind: string, partOf?: string) =>
      createWork(roots, { kind: kind as any, domain: "wolfpack", title: `${kind}-${Math.random().toString(36).slice(2, 6)}`, assignee: "owner", partOf }).item;

    it("allows tasks in the same feature and features under the same initiative", () => {
      const init = mk("initiative");
      const [f1, f2] = [mk("feature", init.id), mk("feature", init.id)];
      const [a, b] = [mk("task", f1.id), mk("task", f1.id)];
      expect(linkWork(roots, b.id, "depends_on", a.id).item.dependsOn).toEqual([a.id]);
      expect(linkWork(roots, f2.id, "depends_on", f1.id).item.dependsOn).toEqual([f1.id]);
      expect(linkWork(roots, b.id, "depends_on", a.id).event).toBeNull(); // already there
    });

    it("refuses cross-feature, cross-initiative, standalone-feature, mixed-kind and initiative links", () => {
      const [i1, i2] = [mk("initiative"), mk("initiative")];
      const [f1, f2, g1] = [mk("feature", i1.id), mk("feature", i1.id), mk("feature", i2.id)];
      const solo = mk("feature");
      const [t1, t2] = [mk("task", f1.id), mk("task", f2.id)];
      const before = readWorkLedger(roots).length;
      expect(() => linkWork(roots, t1.id, "depends_on", t2.id)).toThrow(/same feature/);
      expect(() => linkWork(roots, f1.id, "depends_on", g1.id)).toThrow(/same initiative/);
      expect(() => linkWork(roots, solo.id, "depends_on", f1.id)).toThrow(/same initiative/);
      expect(() => linkWork(roots, t1.id, "depends_on", f1.id)).toThrow(/only depend on a task/);
      expect(() => linkWork(roots, f1.id, "depends_on", t1.id)).toThrow(/another feature/);
      expect(() => linkWork(roots, i1.id, "depends_on", i2.id)).toThrow(/cannot have dependencies/);
      expect(() => linkWork(roots, t1.id, "depends_on", t1.id)).toThrow(/itself/);
      expect(readWorkLedger(roots)).toHaveLength(before);
    });

    it("refuses cycles, direct and transitive", () => {
      const f = mk("feature");
      const [a, b, c] = [mk("task", f.id), mk("task", f.id), mk("task", f.id)];
      linkWork(roots, b.id, "depends_on", a.id);
      linkWork(roots, c.id, "depends_on", b.id);
      expect(() => linkWork(roots, a.id, "depends_on", b.id)).toThrow(/cycle/);
      expect(() => linkWork(roots, a.id, "depends_on", c.id)).toThrow(/cycle/);
    });

    it("records `A blocks B` as `B depends_on A`, and unlinks", () => {
      const f = mk("feature");
      const [a, b] = [mk("task", f.id), mk("task", f.id)];
      linkWork(roots, a.id, "blocks", b.id);
      const state = () => loadWorkState(roots);
      expect(state().get(b.id)!.dependsOn).toEqual([a.id]);
      expect(state().get(a.id)!.blocks).toEqual([]);
      expect(unlinkWork(roots, b.id, "depends_on", a.id).item.dependsOn).toEqual([]);
      expect(unlinkWork(roots, b.id, "depends_on", a.id).event).toBeNull();
      expect(readWorkLedger(roots).at(-1)).toMatchObject({ type: "work.unlinked", rel: "depends_on", target: a.id });
    });
  });

  describe("feature auto-ship", () => {
    const feat = (extra: Record<string, unknown> = {}) =>
      createWork(roots, { kind: "feature", domain: "wolfpack", title: "F", assignee: "owner", stage: "in_build", ...extra } as never).item;
    const task = (partOf: string, stage?: string) => {
      const t = createWork(roots, { kind: "task", domain: "wolfpack", title: "T", assignee: "owner", successCriteria: "done", partOf }).item;
      if (stage) stageWork(roots, t.id, stage);
      return t;
    };
    const stageOf = (id: string) => loadWorkState(roots).get(id as never)!.stage;
    const stagedEvents = (id: string) => readWorkLedger(roots).filter((e) => e.id === id && e.type === "work.staged");

    it("the last task shipping moves the feature to shipped with one staged event and no noted event", () => {
      const f = feat();
      const a = task(f.id),
        b = task(f.id);
      stageWork(roots, a.id, "shipped");
      expect(stageOf(f.id)).toBe("in_build");
      stageWork(roots, b.id, "live");
      expect(stageOf(f.id)).toBe("shipped");
      const evs = readWorkLedger(roots).filter((e) => e.id === f.id);
      expect(evs.at(-1)).toMatchObject({ type: "work.staged", to: "shipped" });
      expect(evs.some((e) => e.type === "work.noted")).toBe(false);
      // shipping again / another no-op call adds nothing
      stageWork(roots, b.id, "live");
      expect(stagedEvents(f.id).filter((e) => (e as { to: string }).to === "shipped")).toHaveLength(1);
    });

    it("archiving counts as done; a feature at plan still ships when its tasks do", () => {
      const f = feat({ stage: "plan" });
      const a = task(f.id);
      archiveWork(roots, a.id);
      expect(stageOf(f.id)).toBe("shipped");
    });

    it("reopening a task, or adding a new one, sends a shipped feature back to in_build", () => {
      const f = feat();
      const a = task(f.id, "shipped");
      expect(stageOf(f.id)).toBe("shipped");
      stageWork(roots, a.id, "in_build");
      expect(stageOf(f.id)).toBe("in_build");
      expect(
        readWorkLedger(roots)
          .filter((e) => e.id === f.id)
          .at(-1),
      ).toMatchObject({ type: "work.staged", to: "in_build" });
      stageWork(roots, a.id, "shipped");
      expect(stageOf(f.id)).toBe("shipped");
      task(f.id);
      expect(stageOf(f.id)).toBe("in_build");
      expect(
        stagedEvents(f.id)
          .map((e) => (e as { to: string }).to)
          .slice(-4),
      ).toEqual(["shipped", "in_build", "shipped", "in_build"]);
    });

    it("leaves no-task, standing, graduated and archived features alone", () => {
      const empty = feat();
      expect(stageOf(empty.id)).toBe("in_build");
      const arch = feat();
      const t = task(arch.id);
      archiveWork(roots, arch.id);
      stageWork(roots, t.id, "shipped");
      expect(stageOf(arch.id)).toBe("in_build");
    });

    it("leaves a graduated feature alone", () => {
      const f = feat();
      const t = task(f.id);
      graduateWork(roots, f.id);
      stageWork(roots, t.id, "shipped");
      expect(stageOf(f.id)).toBe("in_build");
    });

    it("moving a task out of or into a feature recomputes both", () => {
      const a = feat(),
        b = feat();
      const t1 = task(a.id, "shipped"),
        t2 = task(a.id);
      const t3 = task(b.id, "shipped");
      expect(stageOf(a.id)).toBe("in_build");
      expect(stageOf(b.id)).toBe("shipped");
      moveWork(roots, t2.id, b.id); // open task leaves a (a done) and joins b (b reopens)
      expect(stageOf(a.id)).toBe("shipped");
      expect(stageOf(b.id)).toBe("in_build");
      moveWork(roots, t2.id, a.id);
      expect(stageOf(a.id)).toBe("in_build");
      expect(stageOf(b.id)).toBe("shipped");
      void t1;
      void t3;
    });
  });
  describe("loop block", () => {
    const LOOP = { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null };
    const mk = (extra: object = {}) => createWork(roots, { kind: "task", domain: "acme", title: "loopy", assignee: "owner", ...extra }).item;
    const ready = (id: string) => {
      commitWorkItem(roots, loadWorkState(roots).get(id as never)!, "## Prompt\n\nGo.");
      scheduleWork(roots, id, { scheduledFor: "2026-12-25T07:00:00+00:00", durationMinutes: 20 });
    };

    it("refuses a 6-field cron", () => {
      const t = mk();
      expect(() => setLoop(roots, t.id, { ...LOOP, enabled: false, repeat: "0 0 7 * * *" })).toThrow(/Invalid loop: repeat/);
    });

    it("accepts a disabled loop with no prompt, assignee cap or schedule", () => {
      const t = mk();
      expect(setLoop(roots, t.id, { ...LOOP, enabled: false }).item.loop?.enabled).toBe(false);
    });

    it("null removes the loop and a replay of the ledger keeps it while set", () => {
      const t = mk();
      setLoop(roots, t.id, { ...LOOP, enabled: false });
      expect(loadWorkState(roots).get(t.id)!.loop?.repeat).toBe("0 7 * * *");
      setLoop(roots, t.id, null);
      expect(loadWorkState(roots).get(t.id)!.loop).toBeUndefined();
    });

    it("createWork stores a disabled loop", () => {
      const t = mk({ loop: { ...LOOP, enabled: false } });
      expect(loadWorkState(roots).get(t.id)!.loop?.enabled).toBe(false);
    });

    it("an owner write cannot set lastRun; it keeps the existing one", () => {
      const t = mk();
      ready(t.id);
      const run = { at: "2026-12-24T07:00:00Z", status: "ok", summary: "done" };
      setLoop(roots, t.id, { ...LOOP, lastRun: run });
      expect(loadWorkState(roots).get(t.id)!.loop?.lastRun).toBeNull();
      recordLoopRun(roots, t.id, { lastRun: run as never });
      setLoop(roots, t.id, { ...LOOP, whenBusy: "parallel", lastRun: null });
      expect(loadWorkState(roots).get(t.id)!.loop?.lastRun).toEqual(run);
    });

    it("recordLoopRun updates lastRun and scheduledFor only", () => {
      const t = mk();
      ready(t.id);
      setLoop(roots, t.id, LOOP);
      const run = { at: "2026-12-24T07:00:00Z", status: "failed", summary: "boom" };
      const after = recordLoopRun(roots, t.id, { lastRun: run as never, nextRunAt: "2026-12-26T07:00:00+00:00" });
      expect(after.loop).toEqual({ ...LOOP, lastRun: run });
      expect(after.scheduledFor).toBe("2026-12-26T07:00:00+00:00");
      expect(after.durationMinutes).toBe(20);
    });

    it("stores a pick as its own event beside a model-free work.loop, only when it changes, in one write", () => {
      const model = { provider: "acme", id: "small-1" };
      const t = mk({ loop: { ...LOOP, enabled: false, model } });
      setLoop(roots, t.id, { ...LOOP, enabled: false, model });
      setLoop(roots, t.id, { ...LOOP, enabled: false, whenBusy: "parallel", model: null });
      recordLoopRun(roots, t.id, { lastRun: { at: "2026-12-24T07:00:00Z", status: "ok", summary: "done" } });
      const events = readWorkLedger(roots).filter((e) => e.type === "work.loop" || e.type === "work.loop-model");
      expect(events.map((e) => e.type)).toEqual(["work.loop", "work.loop-model", "work.loop", "work.loop", "work.loop-model", "work.loop"]);
      expect(events[3]!.w).toBe(events[4]!.w);
      expect(
        readFileSync(workLedgerFile(roots), "utf-8")
          .split("\n")
          .filter((l) => l.includes('"work.loop"') && l.includes('"model"')),
      ).toEqual([]);
    });

    it("recordLoopRun keeps the loop's model pick", () => {
      const t = mk();
      const model = { provider: "acme", id: "small-1" };
      setLoop(roots, t.id, { ...LOOP, enabled: false, model });
      recordLoopRun(roots, t.id, { lastRun: { at: "2026-12-24T07:00:00Z", status: "ok", summary: "done" } });
      expect(loadWorkState(roots).get(t.id)!.loop?.model).toEqual(model);
    });
  });
});

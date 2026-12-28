import { describe, it, expect } from "vitest";
import {
  WorkId,
  WolfId,
  foldWork,
  projectWork,
  parseWorkEvent,
  assertAdvanceable,
  isComplete,
  isDoneStage,
  isHidden,
  WorkItem as WorkItemSchema,
  placementError,
  isBindable,
  type WorkEvent,
  type WorkItem,
} from "./work.js";
import { DomainId, Slug } from "./knowledge.js";

const id = (s: string) => WorkId.parse(s);
const wolf = (s: string) => WolfId.parse(s);
const dom = (s: string) => DomainId.parse(s);

// A acme/marketing feature with one task under it.
const feature = id("work-acme-Ft00001");
const task = id("work-acme-Tk00002");

const events: WorkEvent[] = [
  {
    type: "work.created",
    id: feature,
    at: "2026-10-09 10:00",
    kind: "feature",
    domain: dom("acme"),
    title: "referral program",
    assignee: wolf("owner"),
    area: Slug.parse("marketing"),
    partOf: null,
    successCriteria: null,
    stage: "plan",
    container: false,
  },
  {
    type: "work.created",
    id: task,
    at: "2026-10-09 10:05",
    kind: "task",
    domain: dom("acme"),
    title: "wire referral codes",
    assignee: wolf("owner"),
    area: Slug.parse("marketing"),
    partOf: feature,
    successCriteria: "code redeems → credit applied",
    stage: "plan",
    container: false,
  },
  { type: "work.staged", id: task, at: "2026-10-09 11:00", to: "in_build" },
  { type: "work.noted", id: task, at: "2026-10-09 11:30", text: "codes generate; redemption WIP" },
  // Legacy work → KB links still parse: references is dropped, graduated_to
  // becomes the graduation date.
  { type: "work.linked", id: task, at: "2026-10-09 12:00", rel: "references", target: "kb-acme-aB3xZ9k" },
  { type: "work.linked", id: feature, at: "2026-10-09 12:05", rel: "graduated_to", target: "kb-acme-Ft00001" },
  { type: "work.assigned", id: task, at: "2026-10-09 12:10", assignee: wolf("alpha") },
];

describe("loop model pick", () => {
  const BLOCK = { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null } as const;
  const MODEL = { provider: "acme", id: "small-1" };
  const item = id("work-acme-Lp00001");
  const at = "2026-10-09 10:00";
  const created = { type: "work.created", id: item, at, kind: "task", domain: "acme", title: "loopy", assignee: "owner" };
  const loop = (value: object | null) => ({ type: "work.loop", id: item, at, loop: value });
  const pick = (model: object | null) => ({ type: "work.loop-model", id: item, at, model });
  const log = [created, loop(BLOCK), pick(MODEL), loop({ ...BLOCK, enabled: false }), pick(null), pick(MODEL), loop(null), loop(BLOCK)].map((e) =>
    parseWorkEvent(e)!,
  );
  const after = (n: number) => foldWork(log.slice(0, n)).get(item)!.loop;

  it("is kept by later loop writes, cleared by null, and dropped with the loop", () => {
    expect(after(3)).toEqual({ ...BLOCK, model: MODEL });
    expect(after(4)).toEqual({ ...BLOCK, enabled: false, model: MODEL });
    expect(after(5)).toEqual({ ...BLOCK, enabled: false });
    expect(after(8)).toEqual(BLOCK);
  });

  it("folds the same from any seed without changing the seed", () => {
    for (let cut = 0; cut <= log.length; cut++) {
      const seed = foldWork(log.slice(0, cut));
      const before = structuredClone([...seed]);
      expect(foldWork(log.slice(cut), seed).get(item)).toEqual(foldWork(log).get(item));
      expect([...seed]).toEqual(before);
    }
  });

  it("is never part of a work.loop event", () => {
    expect(parseWorkEvent(loop({ ...BLOCK, model: MODEL }))).toBeNull();
  });
});

describe("foldWork incremental seed", () => {
  const created = (i: WorkId, extra: Record<string, unknown> = {}): WorkEvent =>
    ({
      type: "work.created",
      id: i,
      at: "2026-10-09 10:00",
      kind: "task",
      domain: dom("acme"),
      title: i,
      assignee: wolf("owner"),
      area: null,
      partOf: null,
      successCriteria: null,
      stage: "plan",
      ...extra,
    }) as WorkEvent;
  const inbox = id("work-acme-In00001");
  const log: WorkEvent[] = [
    created(id("work-acme-Tk00010")),
    created(inbox, { container: true }),
    created(id("work-acme-Tk00011"), { partOf: inbox }),
    { type: "work.staged", id: id("work-acme-Tk00010"), at: "2026-10-09 10:05", to: "approved" } as WorkEvent,
    created(id("work-acme-Tk00012"), { partOf: inbox }),
    created(id("work-acme-Tk00013"), { partOf: id("work-acme-Tk00010") }),
  ];

  it("folding any split of a log with a legacy inbox equals the full fold", () => {
    const full = [...foldWork(log)].map(([k, v]) => [k, v.partOf]);
    expect(full.filter(([, p]) => p === inbox)).toEqual([]);
    for (let cut = 0; cut <= log.length; cut++) {
      const inc = foldWork(log.slice(cut), foldWork(log.slice(0, cut)));
      expect([...inc].map(([k, v]) => [k, v.partOf])).toEqual(full);
    }
  });
});

describe("foldWork", () => {
  it("projects the current state of every work item", () => {
    const items = foldWork(events);
    expect(items.size).toBe(2);

    const f = items.get(feature)!;
    expect(f.kind).toBe("feature");
    expect(f.area).toBe("marketing");
    expect(f.partOf).toBeNull();

    const t = items.get(task)!;
    expect(t.stage).toBe("in_build"); // last staged event wins
    expect(t.partOf).toBe(feature); // the work tree
    expect(t.area).toBe("marketing"); // inherited (set at creation)
    expect(t.assignee).toBe("alpha"); // reassigned from owner → alpha
    expect(t).not.toHaveProperty("log"); // work.noted is ignored by the fold: notes live in the Record
    expect(t).not.toHaveProperty("references");
    expect(t.graduated).toBeNull();
    expect(f.graduated).toBe("2026-10-09");
    expect(f).not.toHaveProperty("graduatedTo");
    expect(t.updated).toBe("2026-10-09"); // last event date
  });

  it("ignores old noted, bound and unbound events, and has no boundBy, log or container on the item", () => {
    const old: WorkEvent[] = [
      { type: "work.bound", id: task, at: "2026-10-10 09:00", wolf: wolf("alpha") },
      { type: "work.noted", id: task, at: "2026-10-10 09:05", text: "a note" },
    ];
    const t = projectWork([...events, ...old], task)!;
    expect(t).toEqual(projectWork(events, task));
    for (const k of ["boundBy", "log", "container"]) expect(t).not.toHaveProperty(k);
  });

  it("drops an old Inbox container and moves its children to the top level", () => {
    const inbox = id("work-acme-Ib00003");
    const evs: WorkEvent[] = [
      { ...(events[0] as object), id: inbox, title: "Inbox", container: true, partOf: null } as WorkEvent,
      { ...(events[1] as object), partOf: inbox } as WorkEvent,
    ];
    const items = foldWork(evs);
    expect([...items.keys()]).toEqual([task]);
    expect(items.get(task)!.partOf).toBeNull();
  });

  it("is a pure fold — same events, same result", () => {
    expect(foldWork(events)).toEqual(foldWork(events));
  });

  it("skips events for an unknown id instead of throwing", () => {
    const orphan: WorkEvent[] = [{ type: "work.staged", id: id("work-acme-Zz99999"), at: "2026-10-09 09:00", to: "shipped" }];
    expect(foldWork(orphan).size).toBe(0);
  });

  it("an item created directly in shipped is shipped on its creation date", () => {
    const born = { ...events[1], at: "2026-11-05 08:00", stage: "shipped" } as WorkEvent;
    expect(projectWork([born], task)!.shipped).toBe("2026-11-05");
  });

  it("records the date of the last transition into shipped, which later notes and stages do not move", () => {
    const more: WorkEvent[] = [
      { type: "work.staged", id: task, at: "2026-11-10 09:00", to: "shipped" },
      { type: "work.staged", id: task, at: "2026-11-12 09:00", to: "in_build" },
      { type: "work.staged", id: task, at: "2026-11-18 09:00", to: "shipped" },
      { type: "work.retitled", id: task, at: "2026-11-21 09:00", title: "renamed" },
      { type: "work.staged", id: task, at: "2026-11-22 09:00", to: "archived" },
    ];
    const t = projectWork([...events, ...more.slice(0, 4)], task)!;
    expect(t.shipped).toBe("2026-11-18");
    expect(t.updated).toBe("2026-11-21");
    expect(projectWork([...events, ...more], task)!.shipped).toBe("2026-11-18");
    expect(projectWork(events, task)!.shipped).toBeUndefined();
  });

  it("folds a legacy staged-to-archived line to the flag, leaving the stage at the last one before it", () => {
    const t = projectWork(
      [
        ...events,
        { type: "work.staged", id: task, at: "2026-11-22 09:00", to: "in_build" },
        { type: "work.staged", id: task, at: "2026-11-23 09:00", to: "archived" },
      ] as WorkEvent[],
      task,
    )!;
    expect(t).toMatchObject({ stage: "in_build", archived: true });
  });

  it("projectWork returns one item or null", () => {
    expect(projectWork(events, task)?.title).toBe("wire referral codes");
    expect(projectWork(events, id("work-acme-NoSuch0"))).toBeNull();
  });
});

describe("parseWorkEvent", () => {
  it("accepts a valid event and rejects junk", () => {
    expect(parseWorkEvent(events[0])).not.toBeNull();
    expect(parseWorkEvent({ type: "work.bogus", id: "x" })).toBeNull();
    expect(parseWorkEvent({ type: "work.created", id: "not-a-work-id" })).toBeNull();
  });
});

describe("assertAdvanceable", () => {
  const taskNoCriteria: WorkItem = {
    id: task,
    nodeType: "work",
    kind: "task",
    domain: dom("acme"),
    area: Slug.parse("marketing"),
    title: "x",
    summary: null,
    stage: "plan",
    assignee: wolf("owner"),
    successCriteria: null,
    partOf: null,
    dependsOn: [],
    blocks: [],
    graduated: null,
    container: false,
    standing: false,
    scheduledFor: null,
    durationMinutes: null,
    log: [],
    created: "2026-10-09" as never,
    updated: "2026-10-09" as never,
  };

  it("blocks a task from leaving plan without a success criterion", () => {
    expect(assertAdvanceable(taskNoCriteria, "in_build")).toMatch(/success_criteria/);
  });

  it("allows it once a criterion is set", () => {
    const ok = { ...taskNoCriteria, successCriteria: "it works" };
    expect(assertAdvanceable(ok, "in_build")).toBeNull();
  });

  it("does not require a criterion for non-task kinds", () => {
    const feat = { ...taskNoCriteria, kind: "feature" as const };
    expect(assertAdvanceable(feat, "in_build")).toBeNull();
  });
});

describe("isComplete", () => {
  it("is true from shipped onward and false before", () => {
    const at = (stage: string) => isComplete({ stage } as Pick<WorkItem, "stage">);
    expect(["shipped", "live", "cancelled"].map(at)).toEqual([true, true, true]);
    expect(["blocked", "nonsense"].map(at)).toEqual([false, false]);
    expect(["idea", "plan", "feasibility", "approved", "in_build"].map(at)).toEqual([false, false, false, false, false]);
  });
});

describe("isDoneStage", () => {
  it("is true for shipped and live only: cancelled is closed, not done", () => {
    expect(["shipped", "live"].map(isDoneStage)).toEqual([true, true]);
    expect(["in_build", "cancelled"].map(isDoneStage)).toEqual([false, false]);
  });
});

describe("archived flag", () => {
  const base = {
    id: "work-wp-aaaaaaa",
    nodeType: "work",
    kind: "task",
    domain: "wp",
    title: "T",
    stage: "in_build",
    assignee: "wolf-a",
    created: "2026-01-01",
    updated: "2026-01-01",
  };
  it("is hidden but not complete, and the archived stage no longer parses", () => {
    const flagged = WorkItemSchema.parse({ ...base, archived: true });
    expect(flagged.archived).toBe(true);
    expect(isHidden(flagged)).toBe(true);
    expect(isComplete(flagged)).toBe(false);
    const plain = WorkItemSchema.parse(base);
    expect(plain.archived).toBeUndefined();
    expect(isHidden(plain)).toBe(false);
    expect(WorkItemSchema.safeParse({ ...base, stage: "archived" }).success).toBe(false);
  });

  it("accepts the blocked (waiting) and cancelled (closed) stages", () => {
    expect(WorkItemSchema.safeParse({ ...base, stage: "blocked" }).success).toBe(true);
    expect(WorkItemSchema.safeParse({ ...base, stage: "cancelled" }).success).toBe(true);
  });
});

describe("placementError / isBindable", () => {
  const p = (kind: string, domain = "wp", container = false) => ({ id: "work-wp-aaaaaaa", kind, domain, title: kind, container }) as any;
  const c = (kind: string, domain = "wp") => ({ kind, domain }) as any;

  it("encodes initiative → feature → task/issue/spike; ideas standalone", () => {
    expect(placementError(c("feature"), p("initiative"))).toBeNull();
    expect(placementError(c("feature"), null)).toBeNull();
    for (const k of ["task", "issue", "spike"]) {
      expect(placementError(c(k), p("feature"))).toBeNull();
      expect(placementError(c(k), p("initiative"))).toBeNull(); // a loose unit under an initiative (signed 2 Dec)
      expect(placementError(c(k), p("task"))).toMatch(/only sit under a feature or an initiative/);
      expect(placementError(c(k), null)).toBeNull(); // no parent = the Inbox (F7-4)
    }
    expect(placementError(c("initiative"), p("initiative"))).toMatch(/cannot have a parent/);
    expect(placementError(c("idea"), p("feature"))).toMatch(/cannot have a parent/);
    expect(placementError(c("task", "other"), p("feature"))).toMatch(/domain/);
  });

  it("only tasks, issues and spikes are bindable", () => {
    expect(["task", "issue", "spike", "feature", "initiative", "idea"].map((k) => isBindable({ kind: k } as any))).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("work.graduated", () => {
  it("sets the graduation date, once", () => {
    const g = foldWork([...events, { type: "work.graduated", id: task, at: "2026-10-11 09:00" }]);
    expect(g.get(task)!.graduated).toBe("2026-10-11");
  });
});

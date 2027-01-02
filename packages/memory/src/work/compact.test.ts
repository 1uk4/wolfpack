import { describe, expect, it } from "vitest";
import { appendCompacting, compactRecord } from "./compact.js";
import { recordVisibleLength } from "@wolfpack/protocol";
import { InMemoryWorkRecordStore, extractRecord } from "../work-log/work-record.js";

const L = (n: number, kind: string, ids: string, text = `line ${n} ${"x".repeat(60)}`) => `- 10:0${n} [alpha\u00b7${kind}] ${text} <!-- src:${ids} -->`;

function setup(body: string, kind: "task" | "feature", reply: unknown | Error) {
  const store = new InMemoryWorkRecordStore({ i: { id: "i", title: "Item", kind, stage: "in_build", body } });
  const calls: string[] = [];
  const engine = {
    call: async (step: string) => {
      calls.push(step);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  } as never;
  return { store, calls, run: (cap = 1000) => compactRecord({ store, engine, id: "i", cap, src: "alpha" }) };
}
const rec = async (s: InMemoryWorkRecordStore) => extractRecord((await s.get("i"))!.body)!;

describe("compactRecord", () => {
  it("merges cited lines into one whose ids are the union of theirs, under the target size", async () => {
    const body = ["## Record", "", L(1, "change", "a,b"), L(2, "change", "c"), L(3, "finding", "d")].join("\n");
    const { store, run } = setup(body, "task", {
      lines: [
        { kind: "change", text: "merged one and two", from: ["l1", "l2"] },
        { kind: "finding", text: "three", from: ["l3"] },
      ],
    });
    const r = await run(1000);
    expect(r).toMatchObject({ ok: true });
    const out = await rec(store);
    expect(out).toContain("[alpha\u00b7change] merged one and two <!-- src:a,b,c -->");
    expect(out).toContain("[alpha\u00b7finding] three <!-- src:d -->");
    expect(out.length).toBeLessThanOrEqual(500);
    expect(r.ok && r.after).toBe(out.length);
  });

  it("shows the model no source comment, batch ones included", async () => {
    const body = ["## Record", "", "- 10:01 [alpha\u00b7change] one <!-- src[batch]: a@2026-10-27T10:00:00.000Z -->", L(2, "change", "b")].join("\n");
    const store = new InMemoryWorkRecordStore({ i: { id: "i", title: "Item", kind: "task", stage: "in_build", body } });
    let prompt = "";
    const engine = { call: async (_step: string, _schema: unknown, o: { prompt: string }) => ((prompt = o.prompt), { lines: [] }) } as never;
    await compactRecord({ store, engine, id: "i", cap: 100, src: "alpha" });
    expect(prompt).toContain("one");
    expect(prompt).not.toContain("src[batch]");
  });

  it("keeps a distilled marker whose line the model did not cite", async () => {
    const body = [
      "## Record",
      "",
      "### Changes",
      "",
      L(1, "Changes", "distilled:t1,distilled:t1:1"),
      L(2, "Changes", "x"),
      "",
      "### Findings",
      "",
      L(3, "Findings", "y"),
    ].join("\n");
    const { store, run } = setup(body, "feature", {
      lines: [
        { kind: "change", text: "only x", from: ["l2"] },
        { kind: "finding", text: "only y", from: ["l3"] },
      ],
    });
    expect((await run()).ok).toBe(true);
    const out = await rec(store);
    expect(out).toMatch(/### Changes[\s\S]*only x <!-- src:x,distilled:t1,distilled:t1:1 -->[\s\S]*### Findings[\s\S]*only y <!-- src:y -->/);
  });

  it("keeps a marker-only line when its whole group is dropped, and keeps feature groups", async () => {
    const body = ["## Record", "", "### Decisions", "", L(1, "Decisions", "distilled:t2,distilled:t2:1"), "", "### Findings", "", L(2, "Findings", "y")].join(
      "\n",
    );
    const { store, run } = setup(body, "feature", { lines: [{ kind: "finding", text: "only y", from: ["l2"] }] });
    await run();
    const out = await rec(store);
    expect(out).toMatch(/### Decisions\n\n- \d\d:\d\d \[alpha\u00b7change\] earlier lines compacted <!-- src:distilled:t2,distilled:t2:1 -->/);
    expect(out).toMatch(/### Findings\n\n- .*only y <!-- src:y -->/);
  });

  it("aborts without writing when the Record changed during the model call", async () => {
    const body = ["## Record", "", L(1, "change", "a"), L(2, "change", "b")].join("\n");
    const { store } = setup(body, "task", null);
    const engine = {
      call: async () => {
        store.items.i!.body += "\n- 11:00 [alpha\u00b7change] late arrival <!-- src:z -->";
        return { lines: [{ kind: "change", text: "m", from: ["l1", "l2"] }] };
      },
    } as never;
    const before = store.items.i!.body;
    const r = await compactRecord({ store, engine, id: "i", cap: 1000, src: "alpha" });
    expect(r).toEqual({ ok: false, reason: "changed" });
    expect(store.items.i!.body).toBe(before + "\n- 11:00 [alpha\u00b7change] late arrival <!-- src:z -->");
  });

  it("a line appended between the re-read and the write makes the write 409; compact retries once on the fresh Record and keeps the line", async () => {
    const body = ["## Record", "", L(1, "change", "a"), L(2, "change", "b")].join("\n");
    const { store } = setup(body, "task", new Error("model down"));
    const writes: string[] = [];
    const realSet = store.setRecord.bind(store);
    store.setRecord = async (id, text, opts) => {
      writes.push(text);
      if (writes.length === 1) store.items.i!.body += "\n- 11:00 [alpha\u00b7change] late arrival <!-- src:z -->"; // lands after compact's re-read
      return realSet(id, text, opts);
    };
    const engine = {
      call: async () => {
        throw new Error("model down");
      },
    } as never;
    const r = await compactRecord({ store, engine, id: "i", cap: 1000, src: "alpha" });
    expect(r).toMatchObject({ ok: true });
    expect(writes).toHaveLength(2);
    expect(await rec(store)).toContain("late arrival <!-- src:z -->");
  });

  it("a second conflict returns {ok:false, reason:'conflict'} without throwing", async () => {
    const body = ["## Record", "", L(1, "change", "a"), L(2, "change", "b")].join("\n");
    const { store } = setup(body, "task", new Error("model down"));
    const realSet = store.setRecord.bind(store);
    let n = 0;
    store.setRecord = async (id, text, opts) => {
      store.items.i!.body += `\n- 11:0${++n} [alpha\u00b7change] racer ${n} <!-- src:r${n} -->`;
      return realSet(id, text, opts);
    };
    const engine = {
      call: async () => {
        throw new Error("model down");
      },
    } as never;
    expect(await compactRecord({ store, engine, id: "i", cap: 1000, src: "alpha" })).toEqual({ ok: false, reason: "conflict" });
    expect(await rec(store)).toContain("racer 2");
  });

  it("falls back to dropping the oldest non-marker lines when the model fails", async () => {
    const lines = [L(1, "change", "distilled:t3,distilled:t3:1"), L(2, "change", "a"), L(3, "change", "b"), L(4, "change", "c"), L(5, "change", "d")];
    const { store, run } = setup(["## Record", "", ...lines].join("\n"), "task", new Error("model down"));
    expect(await run(700)).toMatchObject({ ok: true });
    const out = await rec(store);
    expect(out.replace(/<!--[\s\S]*?-->/g, "").length).toBeLessThanOrEqual(420);
    expect(out).toContain("distilled:t3,distilled:t3:1");
    expect(out).toContain("<!-- src:d -->");
    expect(out).not.toContain("<!-- src:a -->");
  });

  it("when the trim must drop marker lines too, all distilled ids end up on one 'earlier lines compacted' line", async () => {
    const lines = [
      L(1, "change", "distilled:t4,distilled:t4:1"),
      L(2, "change", "distilled:t5,distilled:t5:1"),
      L(3, "change", "distilled:t6,distilled:t6:1"),
      L(4, "change", "d"),
    ];
    const { store, run } = setup(["## Record", "", ...lines].join("\n"), "task", new Error("model down"));
    expect(await run(200)).toMatchObject({ ok: true });
    const out = await rec(store);
    expect(out.replace(/<!--[\s\S]*?-->/g, "").length).toBeLessThanOrEqual(120);
    expect(out).toMatch(/earlier lines compacted <!-- src:(distilled:t[456](:1)?,?){6} -->/);
  });

  it("a Record whose id comments pass the id bound (little text) compacts to one that accepts the next append", async () => {
    const ids = Array.from({ length: 12000 }, (_, i) => `obs${i}`).join(",");
    const lines = [L(1, "change", `distilled:t9,${ids}`, "short"), L(2, "change", "z", "short two")];
    const { store, run } = setup(["## Record", "", ...lines].join("\n"), "task", new Error("model down"));
    expect(await run(6000)).toMatchObject({ ok: true, mode: "trim" });
    const out = await rec(store);
    expect(out.length).toBeLessThan(60000);
    expect(out).toContain("distilled:t9");
    const next = await store.appendRecord("i", [{ at: "2026-01-01T10:00:00Z", src: "alpha", kind: "change", text: "new", ids: ["n1"] }]);
    expect(next).toEqual({ ok: true });
  });

  it("falls back to the trim when the model output is not shorter", async () => {
    const lines = [L(1, "change", "a"), L(2, "change", "b"), L(3, "change", "c")];
    const { store, run } = setup(["## Record", "", ...lines].join("\n"), "task", {
      lines: [
        { kind: "change", text: "y".repeat(200), from: ["l1"] },
        { kind: "change", text: "z".repeat(200), from: ["l2", "l3"] },
      ],
    });
    expect((await run(300)).ok).toBe(true);
    expect((await rec(store)).length).toBeLessThanOrEqual(180);
  });
});

describe("appendCompacting with a batch bigger than the room", () => {
  const mk = (n: number, len = 200) =>
    Array.from({ length: n }, (_, i) => ({
      at: "2026-01-01T10:00:00Z",
      src: "alpha",
      kind: "change" as const,
      text: `obs ${i} `.padEnd(len, "y"),
      ids: [`o${i}`],
    }));
  // Stand-in hub: refuses an append that would push the visible Record past the cap, like the real one.
  const setupFull = (kind: "task" | "feature", n: number) => {
    const body = ["## Record", "", ...Array.from({ length: n }, (_, i) => L(i % 10, "change", `old${i}`, "z".repeat(150)))].join("\n");
    const store = new InMemoryWorkRecordStore({ i: { id: "i", title: "Item", kind, stage: "in_build", body } });
    let appends = 0;
    const real = store.appendRecord.bind(store);
    store.appendRecord = async (id, lines, o) => {
      appends++;
      const cap = kind === "feature" ? 4000 : 6000;
      const before = store.items.i!.body;
      const r = await real(id, lines, o);
      if (r.ok && recordVisibleLength(extractRecord(store.items.i!.body)!) > cap) {
        store.items.i!.body = before;
        return { ok: false, code: "log_full" };
      }
      return r;
    };
    const engine = {
      call: async () => {
        throw new Error("model down");
      },
    } as never;
    return { store, engine, appends: () => appends };
  };

  it("folds a batch several times the cap in chunks, within a bounded number of hub calls", async () => {
    const { store, engine, appends } = setupFull("task", 28);
    const lines = mk(60);
    const r = await appendCompacting({ store, engine, id: "i", kind: "task", src: "alpha", lines });
    expect(r.ok).toBe(true);
    expect(appends()).toBeLessThanOrEqual(24);
    // Everything not compacted away is there; the newest line landed.
    expect(extractRecord((await store.get("i"))!.body)).toContain("obs 59 ");
  });

  it("trims a single line bigger than the room instead of failing", async () => {
    const { store, engine } = setupFull("feature", 20);
    const r = await appendCompacting({ store, engine, id: "i", kind: "feature", src: "alpha", lines: mk(1, 9000) });
    expect(r.ok).toBe(true);
    const out = extractRecord((await store.get("i"))!.body)!;
    expect(out).toContain("obs 0 ");
    expect(out).toContain("\u2026");
  });

  it("still reports log_full when compaction cannot make room", async () => {
    const { store, engine } = setupFull("task", 28);
    store.appendRecord = async () => ({ ok: false, code: "log_full" });
    const r = await appendCompacting({ store, engine, id: "i", kind: "task", src: "alpha", lines: mk(3) });
    expect(r).toMatchObject({ ok: false, code: "log_full" });
  });
});

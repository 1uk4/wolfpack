import { describe, expect, it } from "vitest";
import { LlmInfraError, type Engine } from "@wolfpack/engine";
import { appendWorkLog } from "./work-log.js";
import { WorkPendingState } from "./work-pending.js";
import { InMemoryWorkRecordStore, type AppendRecordResult, type WorkRecordItem } from "./work-record.js";

const item = (over: Partial<WorkRecordItem>): WorkRecordItem => ({ id: "x", title: "T", kind: "task", stage: "in_build", body: "", ...over });
const o = (id: string, work: string, content: string, feature?: string) => ({ id, work, content, ...(feature ? { feature } : {}) });
const NOW = new Date("2026-11-09T14:35:00Z");

function engineOf(answers: Array<unknown | Error>, prompts: string[] = []) {
  return {
    call: async (_step: string, _schema: unknown, p: { prompt: string }) => {
      prompts.push(p.prompt);
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a ?? { lines: [] };
    },
  } as unknown as Engine;
}
const line = (text: string, from: string[], kind = "change") => ({ kind, text, from });

describe("appendWorkLog", () => {
  it("makes one call and one append per task, each to its own task and not the feature", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }), b: item({ id: "b" }), f: item({ id: "f", kind: "feature" }) });
    const prompts: string[] = [];
    const engine = engineOf([{ lines: [line("A did x", ["o1"])] }, { lines: [line("B did y", ["o1"])] }], prompts);
    const out = await appendWorkLog({ engine, store, src: "wolf", now: () => NOW, observations: [o("1", "a", "obs a", "f"), o("2", "b", "obs b", "f")] });
    expect(prompts).toHaveLength(2);
    expect(out.map((x) => `${x.target}:${x.status}`)).toEqual(["a:written", "b:written"]);
    expect((await store.get("a"))!.body).toContain("- 14:35 [wolf·change] A did x <!-- src:1 -->");
    expect((await store.get("b"))!.body).toContain("B did y");
    expect((await store.get("f"))!.body).toBe("");
  });

  it("appends a feature-only observation to the feature", async () => {
    const store = new InMemoryWorkRecordStore({ f: item({ id: "f", kind: "feature" }) });
    const out = await appendWorkLog({
      engine: engineOf([{ lines: [line("F fact", ["o1"], "finding")] }]),
      store,
      src: "w",
      now: () => NOW,
      observations: [
        { id: "9", content: "c", work: "f", feature: "f" },
        { id: "8", content: "d", work: "", feature: "f" },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ target: "f", status: "written", ids: ["9", "8"] });
    expect((await store.get("f"))!.body).toContain("[w·finding] F fact <!-- src:9 -->");
  });

  it("consumes the batch and appends nothing when the model returns no lines", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    const out = await appendWorkLog({ engine: engineOf([{ lines: [] }]), store, src: "w", observations: [o("1", "a", "noise")] });
    expect(out[0]).toMatchObject({ status: "written", ids: ["1"] });
    expect((await store.get("a"))!.body).toBe("");
  });

  it("leaves observations pending on an infra error", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    const out = await appendWorkLog({ engine: engineOf([new LlmInfraError("down")]), store, src: "w", observations: [o("1", "a", "x")] });
    expect(out[0]).toMatchObject({ status: "pending", ids: ["1"], target: "a" });
  });

  it("discards observations of a deleted item", async () => {
    const out = await appendWorkLog({ engine: engineOf([]), store: new InMemoryWorkRecordStore({}), src: "w", observations: [o("1", "gone", "x")] });
    expect(out[0]).toMatchObject({ status: "discarded", reason: "deleted" });
  });

  it("discards observations of an archived item", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a", archived: true }) });
    const out = await appendWorkLog({ engine: engineOf([]), store, src: "w", observations: [o("1", "a", "x")] });
    expect(out[0]).toMatchObject({ status: "discarded", reason: "archived" });
  });

  it("keeps observations pending with reason log_full when the log is full", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "log_full" });
    const out = await appendWorkLog({ engine: engineOf([{ lines: [line("t", ["o1"])] }]), store, src: "w", observations: [o("1", "a", "x")] });
    expect(out[0]).toMatchObject({ status: "pending", reason: "log_full" });
  });

  it("on a full log compacts the Record once and retries the append, which then succeeds", async () => {
    const fill = Array.from({ length: 40 }, (_, i) => `- 10:00 [w·change] old line ${i} ${"x".repeat(130)} <!-- src:old${i} -->`).join("\n");
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a", body: `## Record\n\n${fill}` }) });
    let sets = 0;
    const set = store.setRecord.bind(store);
    store.setRecord = async (id, r) => {
      sets++;
      return set(id, r);
    };
    const steps: string[] = [];
    const engine = {
      call: async (step: string) => {
        steps.push(step);
        return step === "workCompact"
          ? { lines: [{ kind: "change", text: "old work, merged", from: ["l1", "l2", "l3"] }] }
          : { lines: [line("new fact", ["o1"])] };
      },
    } as unknown as Engine;
    const out = await appendWorkLog({ engine, store, src: "w", now: () => NOW, observations: [o("1", "a", "x")] });
    expect(out[0]).toMatchObject({ status: "written" });
    expect(steps).toEqual(["workLog", "workCompact"]);
    expect(sets).toBe(1);
    const body = (await store.get("a"))!.body;
    expect(body).toContain("new fact <!-- src:1 -->");
    expect(body).toContain("old work, merged <!-- src:old0,old1,old2 -->");
  });

  it("keeps observations pending as forbidden when the hub refuses", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "forbidden", message: "not yours" });
    const out = await appendWorkLog({ engine: engineOf([{ lines: [line("t", ["o1"])] }]), store, src: "w", observations: [o("1", "a", "x")] });
    expect(out[0]).toMatchObject({ status: "pending", cause: "forbidden", reason: "not yours" });
  });

  it("records the hub's message in the pending state and reports it once when an append fails", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "error", message: "more than one ## Record heading" });
    const pending = new WorkPendingState(undefined);
    const progress: string[] = [];
    const out = await appendWorkLog({
      engine: engineOf([{ lines: [line("t", ["o1"])] }]),
      store,
      src: "w",
      pending,
      onProgress: (m) => progress.push(m),
      observations: [o("1", "a", "x")],
    });
    expect(out[0]).toMatchObject({ status: "pending", cause: "work-api-unavailable", reason: "more than one ## Record heading" });
    expect(pending.entry("a")?.message).toBe("more than one ## Record heading");
    expect(progress.filter((m) => m.includes("more than one ## Record heading"))).toHaveLength(1);
  });

  it("says a repeated identical append failure once, and clips a long multi-line message to 300 characters", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    const long = `first line\n${"x".repeat(500)}`;
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "error", message: long });
    let t = 1_000_000;
    const pending = new WorkPendingState(undefined, () => t);
    const progress: string[] = [];
    for (let run = 0; run < 2; run++) {
      await appendWorkLog({
        engine: engineOf([{ lines: [line("t", ["o1"])] }]),
        store,
        src: "w",
        pending,
        onProgress: (m) => progress.push(m),
        observations: [o("1", "a", "x")],
      });
      t += 24 * 3_600_000; // past the backoff, so the second run really retries
    }
    expect(progress).toHaveLength(1);
    expect(pending.entry("a")?.tries).toBe(2);
    const stored = pending.entry("a")!.message!;
    expect(stored).toHaveLength(300);
    expect(stored.startsWith("first line xxx")).toBe(true);
    expect(stored.endsWith("\u2026")).toBe(true);
  });

  it("warns again when the failure persists to the 5th try, and when the cause changes", async () => {
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a" }) });
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "error", message: "boom" });
    let t = 1_000_000;
    const pending = new WorkPendingState(undefined, () => t);
    const progress: string[] = [];
    const run = async () => {
      await appendWorkLog({
        engine: engineOf([{ lines: [line("t", ["o1"])] }]),
        store,
        src: "w",
        pending,
        onProgress: (m) => progress.push(m),
        observations: [o("1", "a", "x")],
      });
      t += 24 * 3_600_000;
    };
    for (let i = 0; i < 4; i++) await run();
    expect(progress).toHaveLength(1);
    await run();
    expect(progress).toHaveLength(2);
    expect(progress[1]).toContain("try 5");
    // The cause changes (the log is full), then the same failure returns: said again.
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "log_full" });
    await run();
    store.appendRecord = async (): Promise<AppendRecordResult> => ({ ok: false, code: "error", message: "boom" });
    await run();
    expect(progress).toHaveLength(3);
  });

  it("sends the recent log lines and the observation text, and maps from to observation ids", async () => {
    const body = "## Record\n\n- 10:00 [w·change] earlier line <!-- src:0 -->";
    const store = new InMemoryWorkRecordStore({ a: item({ id: "a", title: "Fix cache", body }) });
    const prompts: string[] = [];
    const engine = engineOf([{ lines: [line("uses TTL", ["o2", "o1"], "decision")] }], prompts);
    await appendWorkLog({ engine, store, src: "w", now: () => NOW, observations: [o("p", "a", "first obs"), o("q", "a", "second obs")] });
    expect(prompts[0]).toContain("earlier line");
    expect(prompts[0]).not.toContain("src:0");
    expect(prompts[0]).toContain("[o2] second obs");
    expect((await store.get("a"))!.body).toContain("[w·decision] uses TTL <!-- src:q,p -->");
  });
});

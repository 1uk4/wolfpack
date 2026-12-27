import { describe, expect, it } from "vitest";
import { GraduationJobSchema, GraduationObservationsSchema, GraduationStatusSchema } from "../index.js";

const preview = {
  itemId: "work-x-1234567",
  kind: "feature",
  title: "F",
  domain: "d",
  contributions: [],
  foldedObservations: 0,
  warnings: [],
  archive: [],
  token: "abc123",
  createdAt: "2026-10-28T10:00:00.000Z",
  readiness: { ready: true },
};

describe("graduation job schemas", () => {
  it("a started job is running", () => {
    const job = { jobId: "j1", kind: "preview", state: "running", startedAt: "2026-10-28T10:00:00.000Z" };
    expect(GraduationJobSchema.parse(job)).toEqual(job);
    expect(GraduationJobSchema.safeParse({ ...job, state: "done" }).success).toBe(false);
    expect(GraduationJobSchema.safeParse({ ...job, kind: "other" }).success).toBe(false);
  });

  it("the status is one of none, running, preview_ready, graduated and error", () => {
    const ok = [
      { state: "none" },
      { state: "running", jobId: "j", kind: "confirm", startedAt: "2026-10-28T10:00:00.000Z" },
      { state: "preview_ready", preview },
      { state: "preview_ready", jobId: "j", preview },
      { state: "preview_ready", jobId: "j", preview, expiresAt: "2026-10-28T11:00:00.000Z", warnings: ["wolf alpha is offline; 3 observations stay with it"] },
      { state: "preview_ready", preview, lastError: { kind: "confirm", code: "engine_error", message: "model exploded" } },
      { state: "graduated", jobId: "j", result: { graduated: true, entries: ["a"], archived: ["x"], lateFolded: 0, unbound: 1, closedThreads: [] } },
      { state: "error", jobId: "j", kind: "preview", code: "preview_stale", message: "gone" },
    ];
    for (const s of ok) expect(GraduationStatusSchema.parse(s)).toEqual(s);
  });

  it("a preview round-trips with and without the Record before/after and the cost (old previews have neither)", () => {
    expect(GraduationStatusSchema.parse({ state: "preview_ready", preview })).toEqual({ state: "preview_ready", preview });
    const rich = {
      ...preview,
      record: { before: "- a\n- a", after: "- a", status: "tidied" },
      cost: { tidyUsd: 0.01, totalUsd: 0.03, capUsd: 1, tokens: { tidy: 120, total: 370 } },
    };
    expect(GraduationStatusSchema.parse({ state: "preview_ready", preview: rich })).toEqual({ state: "preview_ready", preview: rich });
    expect(
      GraduationStatusSchema.safeParse({ state: "preview_ready", preview: { ...preview, record: { before: "a", after: "a", status: "odd" } } }).success,
    ).toBe(false);
  });

  it("a preview_ready lastError needs a kind, a known code and a message", () => {
    expect(GraduationStatusSchema.safeParse({ state: "preview_ready", preview, lastError: { kind: "confirm", code: "weird", message: "m" } }).success).toBe(
      false,
    );
    expect(GraduationStatusSchema.safeParse({ state: "preview_ready", preview, lastError: { kind: "confirm" } }).success).toBe(false);
  });

  it("refuses an unknown state, a preview_ready without the preview and an error with an unknown code", () => {
    expect(GraduationStatusSchema.safeParse({ state: "done" }).success).toBe(false);
    expect(GraduationStatusSchema.safeParse({ state: "preview_ready" }).success).toBe(false);
    expect(GraduationStatusSchema.safeParse({ state: "error", jobId: "j", kind: "preview", code: "weird", message: "m" }).success).toBe(false);
  });

  it("the observation count carries a total and a per-work split", () => {
    const c = {
      total: 3,
      byWork: [
        { id: "a", title: "A", count: 2 },
        { id: "b", count: 1 },
      ],
    };
    expect(GraduationObservationsSchema.parse(c)).toEqual(c);
    expect(GraduationObservationsSchema.safeParse({ total: 1 }).success).toBe(false);
  });
});

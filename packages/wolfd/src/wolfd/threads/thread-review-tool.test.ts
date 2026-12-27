/** thread_review: the digest joins a (fake) Work API with the thread facts the bridge supplies. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadReviewBridge, reviewDigest, type ThreadReviewFacts } from "./thread-review-tool.js";

const FEATURE = "work-wolfpack-vUz5Zuy";
const BODY = [
  "Plan text.",
  "",
  "## Record",
  "- Decided: the work item is the channel",
  "- Step 1 landed",
  "",
  "## Log",
  "- **2026-11-28** — note one",
  "- **2026-11-29** — thread opened with a brief",
].join("\n");

let body = BODY;
let api: Server;
let work: { endpoint: string; token: string };
beforeEach(async () => {
  body = BODY;
  api = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith(`/v1/work/${FEATURE}`))
      res.end(JSON.stringify({ item: { id: FEATURE, title: "Home opens feature threads", kind: "feature", stage: "doing", domain: "wolfpack" }, body }));
    else if (req.url?.startsWith("/v1/work?")) {
      res.end(
        JSON.stringify({
          items: [
            { id: "work-wolfpack-UFxyjXL", title: "Home tools", kind: "task", stage: "review", domain: "wolfpack", dependsOn: [] },
            { id: "work-wolfpack-llye73t", title: "thread_review", kind: "task", stage: "doing", domain: "wolfpack", dependsOn: [] },
          ],
        }),
      );
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { code: "not_found", message: "no", requestId: "r1" } }));
    }
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  work = { endpoint: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, token: "t" };
});
afterEach(() => new Promise<void>((r) => api.close(() => r())));

const bridgeWith = (facts: Partial<ThreadReviewFacts> | undefined): ThreadReviewBridge => {
  const b = new ThreadReviewBridge();
  b.host = { facts: async () => (facts ? { status: "busy", openedByCaller: true, openAsks: [], ...facts } : undefined) };
  return b;
};

describe("thread_review digest", () => {
  it("shows the feature, its tasks, notes, Record, thread state, branch, opener, last reply and open asks", async () => {
    const r = await reviewDigest(
      FEATURE,
      "1",
      bridgeWith({ status: "needs-you", branch: "feat/vUz5Zuy-x", lastReply: "Step 2 is done; tests pass.", openAsks: ["Open a thread for the next step?"] }),
      work,
    );
    expect(r.isError).toBeUndefined();
    expect(r.text).toContain("# Review: work-wolfpack-vUz5Zuy Home opens feature threads");
    expect(r.text).toContain("Stage: doing");
    expect(r.text).toContain("- work-wolfpack-UFxyjXL [review] Home tools");
    expect(r.text).toContain("- work-wolfpack-llye73t [doing] thread_review");
    expect(r.text).toContain("- **2026-11-29** — thread opened with a brief");
    expect(r.text).toContain("- Step 1 landed");
    expect(r.text).toContain("Thread: waiting on you, branch feat/vUz5Zuy-x, opened by this home.");
    expect(r.text).toContain("Unanswered asks (1):\n- Open a thread for the next step?");
    expect(r.text).toContain("Last reply:\nStep 2 is done; tests pass.");
  });

  it("names the base branch only when the thread was cut from a branch-base", async () => {
    const withBase = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x", baseRef: "origin/rel" }), work);
    expect(withBase.text).toContain("branch feat/x, base origin/rel, opened by this home.");
    const without = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x" }), work);
    expect(without.text).toContain("branch feat/x, opened by this home.");
  });

  it("shows autoship only when the thread has it on", async () => {
    const on = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x", autoship: true }), work);
    expect(on.text).toContain("branch feat/x, autoship tasks, opened by this home.");
    const off = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x" }), work);
    expect(off.text).not.toContain("autoship");
  });

  it("shows the thread's last commit and the PR url found in the feature's notes (newest wins); neither line when unknown", async () => {
    body = `${BODY}\n- **2026-11-30** — PR https://github.com/example/repo/pull/41 opened\n- **2026-12-01** — PR moved: https://github.com/example/repo/pull/42 (branch feat/x)`;
    const r = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x", lastCommit: "a1b2c3d fix the thing" }), work);
    expect(r.text).toContain("Last commit: a1b2c3d fix the thing");
    expect(r.text).toContain("PR: https://github.com/example/repo/pull/42");
    // Within one note the last url wins, and trailing punctuation is not part of it.
    body = `${BODY}\n- **2026-12-02** — replaces https://github.com/example/repo/pull/42, see (https://github.com/example/repo/pull/43).`;
    const punct = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x" }), work);
    expect(punct.text).toContain("PR: https://github.com/example/repo/pull/43\n");
    body = BODY;
    const none = await reviewDigest(FEATURE, "1", bridgeWith({ branch: "feat/x" }), work);
    expect(none.text).not.toContain("Last commit:");
    expect(none.text).not.toContain("PR:");
  });

  it("says so when the feature has no thread yet", async () => {
    const r = await reviewDigest(FEATURE, "1", bridgeWith(undefined), work);
    expect(r.text).toContain("Thread: none yet.");
    expect(r.text).toContain("- work-wolfpack-llye73t [doing] thread_review");
    expect(r.text).not.toContain("Last reply");
  });

  it("keeps the tail of a long reply and the whole digest under 4k characters", async () => {
    const long = `${"x".repeat(8000)} FINAL VERDICT`;
    const r = await reviewDigest(FEATURE, "1", bridgeWith({ lastReply: long }), work);
    expect(r.text).toContain("FINAL VERDICT");
    expect(r.text).not.toContain("x".repeat(1300));
    expect(r.text.length).toBeLessThan(4000);
  });

  it("on a busy feature keeps the reply tail and the asks, and shrinks tasks and notes with an 'and N more' line", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: `work-wolfpack-t${String(i).padStart(7, "0")}`,
      title: `task ${i} ${"y".repeat(80)}`,
      kind: "task",
      stage: "doing",
      domain: "wolfpack",
      dependsOn: [],
    }));
    const notes = Array.from({ length: 10 }, (_, i) => `- **2026-11-${10 + i}** — ${"n".repeat(300)}`).join("\n");
    api.removeAllListeners("request");
    api.on("request", (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith(`/v1/work/${FEATURE}`))
        res.end(
          JSON.stringify({
            item: { id: FEATURE, title: "Big", kind: "feature", stage: "doing", domain: "wolfpack" },
            body: `## Record\n${notes}\n\n## Log\n${notes}`,
          }),
        );
      else res.end(JSON.stringify({ items: many }));
    });
    const r = await reviewDigest(FEATURE, "1", bridgeWith({ lastReply: `${"z".repeat(5000)} THE CONCLUSION`, openAsks: ["Ship it?"] }), work);
    expect(r.text.length).toBeLessThanOrEqual(3900);
    expect(r.text).toMatch(/- …and \d+ more tasks/);
    expect(r.text).toContain("Unanswered asks (1):\n- Ship it?");
    expect(r.text.endsWith("THE CONCLUSION")).toBe(true);
  });

  it("still returns the thread part when the Work API has no such item", async () => {
    const r = await reviewDigest("work-wolfpack-nope0000", "1", bridgeWith({ lastReply: "hello" }), work);
    expect(r.isError).toBeUndefined();
    expect(r.text).toContain("Work item unavailable: not found");
    expect(r.text).toContain("Last reply:\nhello");
  });

  it("refuses a work item that is not a feature", async () => {
    api.removeAllListeners("request");
    api.on("request", (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ item: { id: FEATURE, title: "T", kind: "task", stage: "doing", domain: "wolfpack" }, body: "" }));
    });
    const r = await reviewDigest(FEATURE, "1", bridgeWith({}), work);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not a feature");
  });

  it("refuses a malformed id", async () => {
    const r = await reviewDigest("vUz5Zuy", "1", bridgeWith({}), work);
    expect(r.isError).toBe(true);
  });
});

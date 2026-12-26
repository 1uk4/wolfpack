import { describe, expect, it } from "vitest";
import { runFlake } from "./flake.js";
import type { FlakePort } from "./port.js";

const ts = (s: string): string => `2026-03-02T10:00:00.1234567Z ${s}`;
const vitestLog = [
  " \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m slow \u001b[39m pkg/src/alpha.test.ts > alpha > adds\u0007",
  " FAIL  |default| pkg/src/beta.test.ts > beta > waits",
  "AssertionError: expected 1 to be 2",
  "⎯⎯⎯⎯⎯⎯⎯",
  " FAIL   default  pkg/src/gamma.test.ts > gamma",
  "Error: Test timed out in 5000ms.",
]
  .map(ts)
  .join("\n");
const nodeLog = [
  "  ✖ opens the panel (12.5ms)",
  "✖ failing tests:",
  "",
  "test at src/panel.test.ts:4:1",
  "✖ opens the panel (12.5ms)",
  "  AssertionError [ERR_ASSERTION]: 1 == 2",
  "      at TestContext.<anonymous> (file:///x.ts:1:1)",
]
  .map(ts)
  .join("\n");

interface Opts {
  log?: string;
  missing?: string[];
  prBodies?: string[];
  commits?: Record<string, string>;
  expired?: number[];
  offline?: boolean;
}

/** Run 7 has two attempts: job "vitest" fails then passes, "console-tests" fails twice, "ci" is the aggregate. */
function world(o: Opts = {}) {
  let log = o.log ?? "";
  const out: string[] = [];
  const warnings: string[] = [];
  const job = (id: number, name: string, conclusion: string, attempt: number) => ({ id, name, conclusion, started_at: `${attempt}-${name}` });
  const jobs: Record<string, unknown[]> = {
    "1": [job(11, "vitest", "failure", 1), job(12, "console-tests (1/5)", "failure", 1), job(13, "ci", "failure", 1)],
    "2": [job(21, "vitest", "success", 2), job(22, "console-tests (1/5)", "failure", 2)],
  };
  const run = { databaseId: 7, attempt: 2, headSha: "abc123", headBranch: "topic", createdAt: "2026-03-02T09:00:00Z", url: "https://example.test/runs/7" };
  const port: FlakePort = {
    gh(args) {
      if (o.offline) throw new Error("the GitHub CLI is not installed");
      const [a, b] = args;
      if (a === "auth") return "";
      if (a === "repo") return JSON.stringify({ nameWithOwner: "acme/widget" });
      if (a === "pr") return JSON.stringify((o.prBodies ?? []).map((body) => ({ body })));
      if (a === "run") return JSON.stringify(args.includes("ci.yml") ? [run] : []);
      const attempt = /attempts\/(\d+)\/jobs/.exec(b ?? "")?.[1];
      if (attempt) return JSON.stringify({ jobs: jobs[attempt] });
      const id = Number(/jobs\/(\d+)\/logs/.exec(b ?? "")?.[1]);
      if (o.expired?.includes(id)) throw new Error("HTTP 410: Gone");
      return id === 11 ? vitestLog : nodeLog;
    },
    git: (args) => o.commits?.[args.at(-1) ?? ""] ?? "",
    exists: (file) => !o.missing?.includes(file),
    readLog: () => log,
    appendLog: (_path, text) => void (log += text),
    now: () => new Date("2026-03-03T00:00:00Z"),
    print: (t) => out.push(t),
    warn: (t) => warnings.push(t),
  };
  const records = () =>
    log
      .split("\n")
      .filter((l) => l.startsWith("{") && l.endsWith("}"))
      .map((l) => JSON.parse(l) as Record<string, string>);
  return { port, records, out, warnings };
}

const scan = (w: ReturnType<typeof world>) => {
  runFlake(["scan", "--json"], w.port);
  return JSON.parse(w.out.at(-1)!) as { added: number };
};

describe("flake scan", () => {
  it("records every failed test of vitest and node:test jobs, confirmed only when the job later passed", () => {
    const w = world();
    scan(w);
    expect(w.records().map((r) => [r.file, r.name, r.project, r.error, r.status])).toEqual([
      ["pkg/src/alpha.test.ts", "alpha > adds", "slow", "AssertionError: expected 1 to be 2", "confirmed"],
      ["pkg/src/beta.test.ts", "beta > waits", "default", "AssertionError: expected 1 to be 2", "confirmed"],
      ["pkg/src/gamma.test.ts", "gamma", "default", "Error: Test timed out in 5000ms.", "confirmed"],
      ["apps/console/src/panel.test.ts", "opens the panel", "console", "AssertionError [ERR_ASSERTION]: 1 == 2", "unconfirmed"],
    ]);
  });

  it("adds nothing on a second scan, and skips a corrupt line with a warning", () => {
    const w = world({ log: '{"type":"sight' });
    expect(scan(w).added).toBe(4);
    expect(scan(w).added).toBe(0);
    expect(w.records()).toHaveLength(4);
    expect(w.warnings.join()).toContain("corrupt");
  });

  it("warns about an expired log and keeps scanning", () => {
    const w = world({ expired: [11] });
    expect(scan(w).added).toBe(1);
    expect(w.warnings.join()).toContain("410");
  });

  it("fails clearly when the GitHub CLI is unavailable", () => {
    expect(() => scan(world({ offline: true }))).toThrow("not installed");
  });
});

const sighting = (testId: string, runId: number, date: string, status = "confirmed") =>
  JSON.stringify({
    type: "sighting",
    testId,
    file: `${testId}.test.ts`,
    name: testId,
    project: "default",
    error: "Error: x",
    runId,
    attempt: 1,
    job: "vitest",
    sha: "abc",
    branch: "topic",
    date,
    url: "u",
    status,
  });
const attempt = (outcome: string) => JSON.stringify({ type: "attempt", testId: "often", date: "2026-03-01T00:00:00Z", outcome });
const logOf = (...lines: string[]) => lines.join("\n") + "\n";
const two = logOf(sighting("often", 1, "2026-02-01T00:00:00Z"), sighting("often", 2, "2026-02-02T00:00:00Z"), sighting("recent", 3, "2026-02-09T00:00:00Z"));
const next = (o: Opts) => {
  const w = world(o);
  runFlake(["next", "--json"], w.port);
  return (JSON.parse(w.out.at(-1)!) as { test: { id: string; possiblyFixed: boolean } | null }).test;
};

describe("flake next", () => {
  it("picks by confirmed count, then by most recent", () => {
    expect(next({ log: two })?.id).toBe("often");
    const tied = logOf(
      sighting("old", 1, "2026-02-01T00:00:00Z"),
      sighting("new", 2, "2026-02-09T00:00:00Z"),
      sighting("old", 3, "2026-02-02T00:00:00Z", "unconfirmed"),
    );
    expect(next({ log: tied })?.id).toBe("new");
  });

  it.each([
    ["its file is gone", { missing: ["often.test.ts"] }],
    ["an open PR carries its marker", { prBodies: ["Fix.\nflake-id: often\n"] }],
    ["two attempts failed", { log: two + logOf(attempt("failed"), attempt("failed")) }],
    ["it is parked", { log: two + logOf(attempt("parked")) }],
  ])("leaves a test out when %s", (_why, o) => {
    expect(next({ log: two, ...o })?.id).toBe("recent");
  });

  it("ranks a test whose file changed since its last sighting below the others", () => {
    const commits = { "often.test.ts": "d4e5f6\u001f2026-02-05T00:00:00Z\u001ffix wait\n" };
    expect(next({ log: two, commits })?.id).toBe("recent");
    expect(next({ log: two, commits, missing: ["recent.test.ts"] })).toMatchObject({ id: "often", possiblyFixed: true });
  });

  it("prints a dossier without control characters, or one line when there is nothing to do", () => {
    const w = world({ log: two.replaceAll("Error: x", "Error: \\u001b[31mx") });
    runFlake(["next"], w.port);
    expect(w.out.join("\n")).toContain("2026-02-02T00:00:00Z  Error: x  u");
    expect(w.out.join("\n")).not.toContain("\u001b");
    const empty = world();
    runFlake(["next"], empty.port);
    expect(empty.out).toEqual(["No flaky test to fix."]);
  });
});

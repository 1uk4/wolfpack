import { describe, expect, it } from "vitest";
// @ts-expect-error plain mjs
import { decide, main, parseFlakes } from "./merge-green.mjs";

const rules = [{ label: "secret", re: /zebra-host/ }];
const base = { checks: [{ name: "ci", state: "SUCCESS" }], base: "work/x", texts: ["fine"], rules, flakes: ["flaky"] };

describe("merge-green decide", () => {
  it("merges a green PR into a working branch", () => expect(decide(base).action).toBe("merge"));
  it("refuses on a red CI", () => {
    const d = decide({ ...base, checks: [{ name: "ci", state: "FAILURE" }] });
    expect(d.action).toBe("refuse");
    expect(d.reason).toContain("ci:FAILURE");
  });
  it("refuses on a private term in any text, without printing the term", () => {
    const d = decide({ ...base, texts: ["a", "uses zebra-host"] });
    expect(d.action).toBe("refuse");
    expect(d.reason).not.toContain("zebra-host");
  });
  it("always refuses stable, as the PR base and as --expect-base", () => {
    expect(decide({ ...base, base: "stable" }).action).toBe("refuse");
    expect(decide({ ...base, base: "stable", expectBase: "stable" }).action).toBe("refuse");
    expect(decide({ ...base, expectBase: "stable" }).action).toBe("refuse");
  });
  it("refuses a PR whose base differs from the expected target", () => {
    const d = decide({ ...base, base: "work/y", expectBase: "work/x" });
    expect(d.action).toBe("refuse");
    expect(d.reason).toContain("expected work/x");
    expect(decide({ ...base, expectBase: "work/x" }).action).toBe("merge");
  });
  it("reruns a known flake once, then refuses", () => {
    const checks = [{ name: "flaky", state: "FAILURE" }];
    expect(decide({ ...base, checks })).toEqual({ action: "rerun", names: ["flaky"] });
    expect(decide({ ...base, checks, rerun: ["flaky"] }).action).toBe("refuse");
  });
  it("waits while checks are pending", () => expect(decide({ ...base, checks: [{ name: "ci", state: "IN_PROGRESS" }] }).action).toBe("wait"));
  it("parses flake names and skips comments", () => expect(parseFlakes("# c\na\n\n b \n")).toEqual(["a", "b"]));
});

type Check = { name: string; state: string; link?: string };
const ok: Check[] = [{ name: "ci", state: "SUCCESS" }];

/** A scripted runner: `checks` is consumed one entry per checks call (the last repeats); exit codes mimic the real CLI (1 failing/none, 8 pending). */
function harness(checks: (Check[] | "none" | "auth" | "oldGh")[], over: { body?: string; files?: Record<string, string>; env?: Record<string, string> } = {}) {
  const calls: string[][] = [];
  const out: string[] = [];
  let sleeps = 0;
  let i = 0;
  const gh = (args: string[]) => {
    calls.push(args);
    if (args[1] === "view") {
      const view = {
        state: "OPEN",
        baseRefName: "work/x",
        headRefName: "feat/x",
        headRefOid: "abc123",
        title: "t",
        body: over.body ?? "b",
        commits: [{ messageHeadline: "h", messageBody: "" }],
      };
      return { status: 0, stdout: JSON.stringify(view), stderr: "" };
    }
    if (args[1] === "checks") {
      const c = checks[Math.min(i++, checks.length - 1)]!;
      if (c === "auth") return { status: 4, stdout: "", stderr: "authentication required" };
      if (c === "none") return { status: 1, stdout: "", stderr: "no checks reported" };
      // gh < 2.50: `pr checks --json` is an unknown flag (exit 1, empty stdout).
      if (c === "oldGh") return { status: 1, stdout: "", stderr: "unknown flag: --json\nUsage:  gh pr checks [<number> | <url> | <branch>] [flags]" };
      const pending = c.some((x) => x.state === "IN_PROGRESS");
      const status = pending ? 8 : c.some((x) => x.state !== "SUCCESS") ? 1 : 0;
      return { status, stdout: JSON.stringify(c), stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const files: Record<string, string> = { [[".github", "known-flakes.txt"].join("/")]: "flaky", ...(over.files ?? {}) };
  const read = (p?: string) => (p ? Object.entries(files).find(([k]) => p.endsWith(k))?.[1] : undefined) ?? "";
  const deps = {
    gh,
    sleep: async () => void sleeps++,
    log: (s: string) => void out.push(s),
    err: (s: string) => void out.push(s),
    env: over.env ?? {},
    read,
    root: "/repo",
  };
  return { deps, calls, out, sleeps: () => sleeps, merged: () => calls.find((c) => c[1] === "merge") };
}

describe("merge-green main", () => {
  it("waits while checks are pending (exit 8), then merges", async () => {
    const h = harness([[{ name: "ci", state: "IN_PROGRESS" }], ok]);
    expect(await main(["5"], h.deps)).toBe(0);
    expect(h.sleeps()).toBe(1);
    expect(h.merged()).toBeDefined();
  });
  it("waits when no checks are reported yet", async () => {
    const h = harness(["none", ok]);
    expect(await main(["5"], h.deps)).toBe(0);
    expect(h.sleeps()).toBe(1);
  });
  it("merges a green PR pinned to the judged head, printing the target", async () => {
    const h = harness([ok]);
    expect(await main(["5", "--repo", "o/n", "--expect-base", "work/x"], h.deps)).toBe(0);
    expect(h.merged()).toEqual(["pr", "merge", "5", "--repo", "o/n", "--merge", "--match-head-commit", "abc123"]);
    expect(h.out).toContain("Merging #5 (feat/x → work/x)");
  });
  it("reruns a known flake once, waits for the rerun, then refuses if it fails again", async () => {
    const red: Check[] = [{ name: "flaky", state: "FAILURE", link: "https://x/actions/runs/77/job/1" }];
    const h = harness([red, [{ ...red[0]!, state: "IN_PROGRESS" }], red]);
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.calls.filter((c) => c[1] === "rerun")).toEqual([["run", "rerun", "77", "--failed"]]);
    expect(h.merged()).toBeUndefined();
  });
  it("counts a missing run id as not rerun and refuses", async () => {
    const h = harness([[{ name: "flaky", state: "FAILURE" }]]);
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.calls.some((c) => c[1] === "rerun")).toBe(false);
  });
  it("refuses at once, naming the minimum gh version, when gh is too old for pr checks --json", async () => {
    const h = harness(["oldGh", ok]);
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.calls.filter((c) => c[1] === "checks")).toHaveLength(1);
    expect(h.sleeps()).toBe(0);
    expect(h.out.join("\n")).toContain("2.50");
    expect(h.merged()).toBeUndefined();
  });
  it("refuses at once when the checks call exits unexpectedly (auth or network)", async () => {
    const h = harness(["auth"]);
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.sleeps()).toBe(0);
    expect(h.out.join("\n")).toContain("exit 4");
  });
  it("reports an invalid denylist pattern by line only, reading WOLFPACK_PRIVATE_TERMS", async () => {
    const h = harness([ok], { files: { "ext.txt": "ok\tfine\nbad\tsecret-(" }, env: { WOLFPACK_PRIVATE_TERMS: "/priv/ext.txt" } });
    expect(await main(["5"], h.deps)).toBe(1);
    const text = h.out.join("\n");
    expect(text).toContain("invalid pattern");
    expect(text).not.toContain("secret-");
  });
  it("refuses a red CI that is not a known flake", async () => {
    const h = harness([[{ name: "ci", state: "FAILURE" }]]);
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.merged()).toBeUndefined();
  });
  it("reads the external denylist and never prints the term", async () => {
    const h = harness([ok], { body: "mentions zebra-host", files: { "ext.txt": "ext\tzebra-host" }, env: { WOLFPACK_PRIVACY_DENYLIST: "/priv/ext.txt" } });
    expect(await main(["5"], h.deps)).toBe(1);
    expect(h.merged()).toBeUndefined();
    expect(h.out.join("\n")).toContain("ext");
    expect(h.out.join("\n")).not.toContain("zebra-host");
  });
});

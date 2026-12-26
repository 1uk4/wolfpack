import { describe, it, expect } from "vitest";
import {
  lintKnowledge,
  brokenLinks,
  wikilinkTargets,
  stripBrokenLinks,
  stripProperties,
  stripLedeRepeat,
  stripDetailHeading,
  splitHistory,
  hardFindings,
  describeFindings,
  scrubDeployStatus,
  deployStatusLines,
  dropDeployStatusLines,
} from "./knowledge-lint.js";

const codes = (body: string, extra: Partial<Parameters<typeof lintKnowledge>[0]> = {}) => lintKnowledge({ body, ...extra }).map((f) => f.code);

describe("lintKnowledge: title length", () => {
  it("flags a sentence-long title and accepts a short noun phrase", () => {
    const long = "Globex Dispatch is a rebuild of the Base44 dispatcher app, kept to its ideas and look, living in a private repo";
    expect(codes("x", { title: long })).toContain("long-title");
    expect(codes("x", { title: "Globex Dispatch rebuild of the Base44 dispatcher" })).not.toContain("long-title");
    expect(hardFindings(lintKnowledge({ body: "x", title: long }))).toEqual([]);
  });
});

describe("lintKnowledge: positives (text from real den topics)", () => {
  it("commit hashes in commit context", () => {
    expect(codes("## Fix (commit ee17088)\nThe helper connects.")).toContain("commit-hash");
    expect(codes("Commit e23309c: backoff retry logic, polling reconnection.")).toContain("commit-hash");
    expect(codes("- **A+B (8f61c3d)**: outage backoff (1, 2, 4, 8, max 15 min)")).toContain("commit-hash");
    expect(codes("- **E (537dbfe; follow-up 276f6a9)**: both adapters report stop reason")).toContain("commit-hash");
    expect(codes("- 6 temperature-deprecated 400s: fixed by a5d377b.")).toContain("commit-hash");
  });
  it("commit hashes in History lines count too", () => {
    expect(codes("## History\n\n- Until 2026-10-21: timer was 15 minutes. Now it is 1 minute (2a47c99).")).toContain("commit-hash");
  });
  it("task and work ids", () => {
    expect(codes("Tracked in work-wolfpack-Tz00003.")).toContain("work-id");
    expect(codes("Finished task AbC1234 yesterday.")).toContain("work-id");
  });
  it("a work id is allowed in History lines only", () => {
    const hist = "## Design\nOne item per run.\n\n## History\n\n- 2026-10-22: sweep takes one item per run (work-wolfpack-Tz00003).";
    expect(codes(hist)).not.toContain("work-id");
    expect(codes(hist, { workIds: "none" })).toContain("work-id");
    expect(codes("## Design\nOne item per run (work-wolfpack-Tz00003).\n\n## History\n\n- x")).toContain("work-id");
    expect(codes("x", { title: "Sweep work-wolfpack-Tz00003" })).toContain("work-id");
    expect(codes("x", { summary: "See work-wolfpack-Tz00003." })).toContain("work-id");
    expect(codes("x", { properties: { origin: "work-wolfpack-Tz00003" } })).toContain("work-id");
    // a task id, hash or test count in History is still noise
    expect(codes("## History\n\n- 2026-10-22: done in commit ee17088 (work-wolfpack-Tz00003).")).toContain("commit-hash");
    expect(codes("## History\n\n- 2026-10-22: Finished task AbC1234.")).toContain("work-id");
  });
  it("test counts and suite status", () => {
    expect(codes("Verified the helper connects. 682 tests passed at the time.")).toContain("test-count");
    expect(codes("Build passes; 2 new tests cover the default.")).not.toContain("test-count");
    expect(codes("The suite is green.")).toContain("test-count");
    expect(codes("Full vitest run (758 tests)")).toContain("test-count");
  });
  it("deploy / verified status", () => {
    expect(codes("## Current design (deployed)\n- one item per sweep")).toContain("deploy-status");
    expect(codes("# KB Sweep Merge Pipeline (deployed to the librarian and Alpha)\n")).toContain("deploy-status");
    expect(codes("Deployed to the VPS with the Oct 22 sync.")).toContain("deploy-status");
    expect(codes("Verified live on a real inbox item.")).toContain("deploy-status");
  });
  it("dated headings", () => {
    expect(codes("## Session 2026-10-22\ntext")).toContain("dated-heading");
    expect(codes("## Week 43 planning\ntext")).toContain("dated-heading");
    expect(codes("## As of 2026-10-22\ntext")).toContain("dated-heading");
  });
  it("oversize body (History excluded), no domain exempt", () => {
    const big = "word ".repeat(1500);
    expect(codes(big)).toContain("oversize");
    expect(codes("short\n\n## History\n\n" + "- Until 2026-10-01: x. Now y.\n".repeat(400))).not.toContain("oversize");
    expect(codes(big, { cap: 10000 })).not.toContain("oversize");
  });
  it("lede repeated in the body", () => {
    const lede = "The sweep merges one contribution per run into the best matching entry.";
    expect(codes(`${lede}\n\n## How it works\nstuff`, { summary: lede })).toContain("lede-repeat");
    expect(codes(`## How it works\nstuff`, { summary: lede })).not.toContain("lede-repeat");
  });
  it("forbidden property keys", () => {
    const f = lintKnowledge({ body: "x", properties: { commit: "abc", "test-count": "42", "eval-score": "9", task: "t", "work-id": "w", host: "my-hub" } });
    expect(
      f
        .filter((x) => x.code === "forbidden-property")
        .map((x) => x.sample)
        .sort(),
    ).toEqual(["commit", "eval-score", "task", "test-count", "work-id"]);
  });
});

describe("lintKnowledge: negatives", () => {
  it("a cleaned entry's dated History lines are fine (dates are legitimate there)", () => {
    const body = [
      "## How it works\nThe sweep takes one contribution per run.",
      "## History",
      "- Until 2026-10-16: the sweep ran from a systemd timer every 15 minutes. Now the harness `setInterval` is the single scheduler.",
      "- Until 2026-10-22: one cosine threshold 0.72. Now the calibrated 0.69/0.90 band with an LLM subject check applies.",
    ].join("\n\n");
    expect(codes(body)).toEqual([]);
  });
  it("ids, env names, paths and entry ids are not hashes", () => {
    expect(codes("See kb-wolfpack-Tz00009 and packages/kb/src/librarian/sweep.ts. Set KB_SWEEP_BATCH=1; 0.6*600000/15 ms.")).toEqual([]);
    expect(codes("The mirror is at ~/wolves/knowledge/base. The id is deadbeef-0000 and the number 1234567890 is a size.")).toEqual([]);
    expect(codes("Entry ids look like kb-wolfpack-ab12cd3 and den ids like <topicId>~<slug>.")).toEqual([]);
  });
  it("code fences are ignored", () => {
    expect(codes("```\ngit show ee17088 # commit\n```\nplain prose")).toEqual([]);
  });
  it("plain prose with 'task' and 'tests' words", () => {
    expect(codes("Each task handler runs the tests before the build. Two tests cover the default.")).toEqual([]);
  });
  it("the eval topic is clean", () => {
    expect(codes("24 questions with answers verified against code and repos (never against the KB): 13 wolfpack, 8 acme, 3 personal.")).toEqual([]);
  });
});

describe("strip helpers", () => {
  it("drops forbidden properties, keeps the rest", () => {
    expect(stripProperties({ commit: "a", host: "my-hub", "test-count": "3" })).toEqual({ host: "my-hub" });
  });
  it("drops a repeated lede paragraph", () => {
    const lede = "The sweep merges one contribution per run into the best matching entry.";
    expect(stripLedeRepeat(lede, `${lede}\n\n## A\n\ntext`)).toBe("## A\n\ntext");
    expect(stripLedeRepeat("short", "short\n\nx")).toBe("short\n\nx");
  });
  it("drops a ## Detail heading", () => {
    expect(stripDetailHeading("## Detail\n\nprose\n\n## History\n")).toBe("prose\n\n## History\n");
  });
  it("splits History and describes findings", () => {
    expect(splitHistory("a\n\n## History\n- x").history).toBe("## History\n- x");
    const f = lintKnowledge({ body: "Commit e23309c: x" });
    expect(hardFindings(f)).toHaveLength(1);
    expect(describeFindings(f)).toMatch(/^- commit-hash:/);
  });
});

describe("broken wikilinks", () => {
  const live = new Set(["kb-wolfpack-AbC1234"]);
  it("flags a link to no existing entry (placeholders too) as a hard finding", () => {
    const f = lintKnowledge({ body: "See [[kb-wolfpack-AbC1234]], [[kb-...]] and [[NEW-x|y]].", liveIds: live });
    expect(f.map((x) => x.code)).toEqual(["broken-link"]);
    expect(hardFindings(f)).toHaveLength(1);
    expect(f[0].message).toContain("kb-..., NEW-x");
  });
  it("is off without live ids and ignores code fences", () => {
    expect(lintKnowledge({ body: "[[nothing]]" })).toEqual([]);
    expect(brokenLinks("```\n[[x]]\n```", live)).toEqual([]);
  });
  it("strips the brackets and keeps the text", () => {
    expect(stripBrokenLinks("a [[kb-...]] b [[x|the x]] c [[kb-wolfpack-AbC1234#h|ok]]", live)).toEqual({
      text: "a kb-... b the x c [[kb-wolfpack-AbC1234#h|ok]]",
      stripped: ["kb-...", "x"],
    });
    expect(stripBrokenLinks("old [[x]]\nnew [[y]]", live, new Set(["old [[x]]"])).text).toBe("old [[x]]\nnew y");
  });
});

describe("wikilinkTargets", () => {
  it("lists unique targets in order, without aliases, anchors or code fences", () => {
    expect(wikilinkTargets("a [[x|the x]] b [[y#h]] [[x]]\n```\n[[z]]\n```\n[[]]")).toEqual(["x", "y"]);
  });
});

describe("empty wikilink targets", () => {
  it("brokenLinks flags them, wikilinkTargets skips them", () => {
    expect(brokenLinks("a [[]] b [[ ]]", new Set())).toEqual([""]);
    expect(wikilinkTargets("a [[]] b [[ ]]")).toEqual([]);
  });
});

describe("dropDeployStatusLines", () => {
  it("drops a flagged table row the sentence scrub leaves, keeping fences and History", () => {
    const body = "Intro.\n| Status | deployed to the VPS |\n| Budget | 40s |\n```\nShipped: x\n```\n## History\n- Deployed to the VPS\n";
    expect(deployStatusLines(body)).toEqual(["| Status | deployed to the VPS |"]);
    expect(dropDeployStatusLines(body)).toBe("Intro.\n| Budget | 40s |\n```\nShipped: x\n```\n## History\n- Deployed to the VPS\n");
  });
  it("keeps the rest of a long paragraph line and drops only the flagged sentence", () => {
    const keep = "The curator sweeps every topic once an hour and writes the result to the ledger so the next run can skip unchanged ones.";
    const long = `${keep} It was deployed to the VPS last week. Failures are retried twice.`;
    expect(dropDeployStatusLines(long)).toBe(`${keep} Failures are retried twice.`);
  });
  it("leaves a long line in place when no sentence can be dropped cleanly", () => {
    const long = "| Field | Value | Notes that go on for a while so that the row is clearly longer than the short-line limit used here | deployed to the VPS |";
    const body = `${long}\n|---|---|---|---|\n| a | b | c | d |`;
    expect(dropDeployStatusLines(body)).toBe(body);
  });
  it("does not read a hyphenated word like live-preview as a status label", () => {
    const body = "- Live-preview mode renders the draft as you type.";
    expect(deployStatusLines(body)).toEqual([]);
    expect(dropDeployStatusLines(body)).toBe(body);
  });
  it("keeps a table header row (and its separator) rather than leaving an orphan separator", () => {
    const body = "| Status | deployed to the VPS |\n|---|---|\n| a | b |";
    expect(dropDeployStatusLines(body)).toBe(body);
  });
  it("never drops a heading", () => {
    const body = "## Deployed to the VPS\nText.";
    expect(dropDeployStatusLines(body)).toBe(body);
  });
  it("removes a heading the drop emptied and collapses the blank lines it leaves", () => {
    const body = "## A\nText.\n\n## Rollout\n\n- Deployed to the VPS.\n\n## B\nMore.\n";
    expect(dropDeployStatusLines(body)).toBe("## A\nText.\n\n## B\nMore.\n");
  });
});

describe("scrubDeployStatus", () => {
  const cases: Array<[string, string, string]> = [
    ["removes a parenthetical", "The panel opens on tap (shipped).", "The panel opens on tap."],
    ["removes a parenthetical with a target mid-line", "The hub runs a curator (deployed to my-hub) every hour.", "The hub runs a curator every hour."],
    ["strips a leading label in a quote", "> Shipped: the panel opens on tap", "> The panel opens on tap"],
    ["strips a leading label in a heading", "## Live: the panel", "## The panel"],
    ["strips a bold label with the colon inside", "- **Verified:** the panel opens on tap", "- The panel opens on tap"],
    ["strips a bold label with the colon outside", "- **Verified**: the panel opens on tap", "- The panel opens on tap"],
    ["keeps the case of a lowercase brand name", "Shipped: iOS opens the panel", "iOS opens the panel"],
    [
      "drops the whole sentence for a mid-text status phrase",
      "The panel opens. It was verified live on the VPS today. Config applies at next boot.",
      "The panel opens. Config applies at next boot.",
    ],
    ["drops a final status sentence", "The panel opens on tap. Status: done", "The panel opens on tap."],
    ["drops a bullet that is only a status sentence", "- Deployed to the VPS.", ""],
    ["rewords a need-a-restart fact instead of dropping it", "Config changes need a restart.", "Config changes take effect after a restart."],
    ["rewords needs-a-restart, keeping a leading capital", "Each wolf. Needs a restart.", "Each wolf. Takes effect after a restart."],
    ["drops a sentence awaiting a deploy", "The panel opens. It is awaiting a deploy. Done.", "The panel opens. Done."],
    ["does not touch inline code or spacing elsewhere", "Run `a  b` here  now (shipped) ok", "Run `a  b` here  now ok"],
  ];
  it.each(cases)("%s", (_n, before, after) => {
    expect(scrubDeployStatus(before)).toBe(after);
  });
  it("leaves the lint no deploy-status finding", () => {
    const out = scrubDeployStatus("A (shipped) b. Verified live in production here.\nShipped: x");
    expect(lintKnowledge({ body: out, workIds: "none" }).map((f) => f.code)).not.toContain("deploy-status");
  });
  it("drops a line that is only status and leaves History and code fences alone", () => {
    const body = "# T\n\nKeeps state.\nStatus: deployed\n```\nShipped: x\n```\n\n## History\n- Shipped: the thing (deployed to the VPS)\n";
    expect(scrubDeployStatus(body)).toBe("# T\n\nKeeps state.\n```\nShipped: x\n```\n\n## History\n- Shipped: the thing (deployed to the VPS)\n");
  });
});

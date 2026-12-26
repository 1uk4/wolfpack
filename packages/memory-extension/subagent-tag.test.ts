/** The durable sub-agent lookups read both registry files: child-threads.json and an old-shape subagents.json. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { durableSubagent, knownChildren } from "./subagent-tag.js";

let den = "";
afterEach(() => rmSync(den, { recursive: true, force: true }));

it("finds a child named in either registry file", () => {
  den = mkdtempSync(join(tmpdir(), "subagent-tag-"));
  mkdirSync(join(den, "wolfd"));
  writeFileSync(join(den, "wolfd", "subagents.json"), JSON.stringify({ children: [{ conversationId: "5", agent: "scout", name: "old", taskId: "work-x-1" }] }));
  expect(durableSubagent(den, 5)).toEqual({ agent: "scout", taskId: "work-x-1" });
  writeFileSync(
    join(den, "wolfd", "child-threads.json"),
    JSON.stringify({ threads: [{ id: "n", conversationId: "6", summary: { agent: "scout", name: "new", taskId: "work-x-2" }, child: {} }] }),
  );
  expect(durableSubagent(den, 6)).toEqual({ agent: "scout", taskId: "work-x-2" });
  expect(
    knownChildren(den)
      .map((c) => c.name)
      .sort(),
  ).toEqual(["new", "old"]);
});

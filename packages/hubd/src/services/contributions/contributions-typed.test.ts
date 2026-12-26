/** storeContribution on the typed schema: a named diff is stored as the update's body, an unknown field is refused naming it. */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseContribution } from "@wolfpack/kb-curate/librarian";
import { ContributionError, storeContribution } from "./contributions.js";

const root = mkdtempSync(join(tmpdir(), "hubd-typed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const actor = { id: "ranger", kind: "wolf" as const };
const diff = "@@ -1 +1 @@\n-a\n+b\n";
const update: Record<string, unknown> = {
  from: "ranger",
  denTopicId: "alpha",
  change: "update",
  contentHash: "11507a0e2f5e69d5dfa40a62a1bd7b6ee57e6bcd85c67c9b8431b36fff21c437",
  prevHash: "cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4",
  domainHint: "demo",
  summary: "Summary line.",
  submitted: "2026-12-01 10:00",
  targets: ["kb-demo-a1"],
  baseHash: "cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4",
  diff,
};
const read = (id: string) => {
  const file = readdirSync(join(root, "ranger")).find((f) => f.startsWith(`${id}-`));
  return parseContribution(join(root, "ranger", file as string), "ranger");
};
const send = (json: Record<string, unknown>) => storeContribution(root, actor, { text: JSON.stringify(json), json }, root);

describe("storeContribution typed body", () => {
  it("stores an update's named diff as its body, the same as the legacy body form", () => {
    expect(send(update).duplicate).toBe(false);
    const file = readdirSync(join(root, "ranger")).find((f) => f.endsWith(".md"));
    expect(readFileSync(join(root, "ranger", file as string), "utf-8")).toContain("+b");
  });

  it("maps a legacy update (diff in body, no diff) to the same stored diff", () => {
    const { diff: _d, ...legacy } = update;
    send({ ...legacy, denTopicId: "legacy", body: diff });
    expect(read("legacy").body).toBe(`Summary line.\n\n${diff.trim()}`);
  });

  it("accepts the field set the feeders send, submitter included, and ignores it (the hub derives it from the actor)", () => {
    const { diff: _d, ...legacy } = update;
    send({ ...legacy, denTopicId: "fed", body: diff, submitter: "operator", host: "demo-host" });
    expect(read("fed").submitter).toBe("wolf");
  });

  it("refuses a create that carries diff, baseHash or targets", () => {
    const create = {
      from: "ranger",
      denTopicId: "made",
      change: "create",
      contentHash: "11507a0e2f5e69d5dfa40a62a1bd7b6ee57e6bcd85c67c9b8431b36fff21c437",
      prevHash: null,
      domainHint: "demo",
      summary: "S.",
      submitted: "2026-12-01 10:00",
      body: "b",
    };
    for (const extra of [{ diff }, { baseHash: "abc" }, { targets: ["kb-demo-a1"] }]) {
      expect(() => send({ ...create, ...extra })).toThrow(/is for an update only/);
    }
  });

  it("refuses an unknown field and names it", () => {
    expect(() => send({ ...update, denTopicId: "beta", colour: "red" })).toThrow(ContributionError);
    expect(() => send({ ...update, denTopicId: "beta", colour: "red" })).toThrow(/colour: unknown field/);
  });
});

import { describe, expect, it } from "vitest";
import { parse, UsageError } from "./parse.js";
import { helpText } from "./help.js";
import { COMMANDS, type Command } from "./table.js";

const noop = async () => {};
const fixture: Command[] = [
  { group: "alpha", verb: "go", summary: "go", args: [{ name: "name", required: true }], flags: [{ name: "dry-run", type: "boolean" }, { name: "since", type: "string" }, { name: "set", type: "list" }], run: noop },
  { group: "demo", summary: "legacy", args: [], flags: [], passthrough: true, legacy: "own parser", run: noop },
];

const usageError = (argv: string[], table = fixture) => {
  try {
    parse(argv, table);
  } catch (e) {
    expect(e).toBeInstanceOf(UsageError);
    return (e as Error).message;
  }
  throw new Error("expected a UsageError");
};

describe("cli parser", () => {
  it("rejects an unknown flag instead of dropping it", () => {
    expect(usageError(["alpha", "go", "x", "--dry-runn"])).toContain("--dry-runn");
    // against the real table: a mistyped dry-run on a real verb
    expect(usageError(["work", "backfill-feature-stages", "--dryrun"], COMMANDS)).toContain("--dryrun");
  });

  it("rejects a string flag with no value", () => {
    expect(usageError(["alpha", "go", "x", "--since"])).toContain("--since");
  });

  it("rejects an unknown verb and an unknown group", () => {
    expect(usageError(["alpha", "stop"])).toContain("stop");
    expect(usageError(["nope"])).toContain("nope");
  });

  it("rejects a missing positional", () => {
    expect(usageError(["alpha", "go"])).toContain("name");
  });

  it("-- ends flags, so a dash word after it is a positional", () => {
    const r = parse(["alpha", "go", "--dry-run", "--", "--dry-run"], fixture);
    expect(r).toMatchObject({ kind: "run", args: ["--dry-run"], flags: { "dry-run": true } });
  });

  it("collects list flags and --flag=value", () => {
    const r = parse(["alpha", "go", "x", "--set", "a=1", "--set=b=2", "--since=7d"], fixture);
    expect(r).toMatchObject({ kind: "run", args: ["x"], flags: { set: ["a=1", "b=2"], since: "7d" } });
  });

  it("a passthrough entry forwards the rest argv unchanged", () => {
    const r = parse(["demo", "--weird", "x", "--", "-y"], fixture);
    expect(r).toMatchObject({ kind: "run", rest: ["--weird", "x", "--", "-y"] });
  });

  it("help lists table entries, and no longer advertises the stale ones", () => {
    const top = helpText(COMMANDS);
    expect(top).toContain("deploy");
    expect(top).toContain("work doctor");
    const all = COMMANDS.map((c) => helpText(COMMANDS, c.group)).join("\n") + top;
    expect(all).not.toContain("add domain");
    expect(all).not.toContain("--runtime");
    expect(all).not.toContain("--rotate-key");
    expect(usageError(["add", "domain", "x"], COMMANDS)).toContain("domain");
  });
});

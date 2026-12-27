import { describe, expect, it } from "vitest";
import { buildCtx, parse, UsageError } from "./parse.js";
import { helpText } from "./help.js";
import { COMMANDS, type Command } from "./table.js";

const noop = async () => {};
const fixture: Command[] = [
  {
    group: "alpha",
    verb: "go",
    summary: "go",
    args: [{ name: "name", required: true }],
    flags: [
      { name: "dry-run", type: "boolean" },
      { name: "since", type: "string" },
      { name: "set", type: "list" },
    ],
    run: noop,
  },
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
  it("rejects an empty --flag= value, and an unknown verb's list has no 'undefined'", () => {
    expect(usageError(["alpha", "go", "x", "--since="])).toContain("--since needs a value");
    const msg = usageError(
      ["demo2", "nope"],
      [
        ...fixture,
        { group: "demo2", verb: "a", summary: "a", args: [], flags: [], run: noop },
        { group: "demo2", summary: "bare", args: [], flags: [], run: noop },
      ],
    );
    expect(msg).not.toContain("undefined");
  });
  it("rejects an unknown flag instead of dropping it", () => {
    expect(usageError(["alpha", "go", "x", "--dry-runn"])).toContain("--dry-runn");
    // against the real table: a mistyped dry-run on a real verb
    expect(usageError(["pack", "apply", "--dryrun"], COMMANDS)).toContain("--dryrun");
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

  it("kb and memory hub verbs fail not_ready (exit 6) until F8/F9; legacy kb verbs still passthrough; unknown kb verbs are usage errors", async () => {
    const { toExit } = await import("./errors.js");
    const exitOf = async (argv: string[]) => {
      const r = parse(argv, COMMANDS);
      if (r.kind !== "run") throw new Error("expected run");
      try {
        await r.command.run({ ctx: buildCtx(r.flags), args: r.args, flags: r.flags, rest: r.rest });
      } catch (e) {
        return toExit(e);
      }
      throw new Error("expected a throw");
    };
    expect(await exitOf(["kb", "search", "foo"])).toMatchObject({ code: "not_ready", exitCode: 6, message: "kb search needs the hub kb routes (F8)" });
    expect(await exitOf(["memory", "status"])).toMatchObject({ code: "not_ready", exitCode: 6 });
    expect(parse(["kb", "status"], COMMANDS)).toMatchObject({ kind: "run", rest: ["status"], command: { passthrough: true } });
    expect(parse(["kb", "rebuild", "d"], COMMANDS)).toMatchObject({ kind: "run", rest: ["rebuild", "d"], command: { passthrough: true } });
    expect(usageError(["kb", "bogus"], COMMANDS)).toContain("bogus");
  });

  it("help lists table entries, and no longer advertises the stale ones", () => {
    const top = helpText(COMMANDS);
    expect(top).toContain("update apply");
    expect(top).toContain("workspace doctor");
    const all = COMMANDS.map((c) => helpText(COMMANDS, c.group)).join("\n") + top;
    expect(all).not.toContain("add domain");
    expect(all).not.toContain("--runtime");
    expect(all).not.toContain("--rotate-key");
    expect(usageError(["add", "domain", "x"], COMMANDS)).toContain("add");
  });

  it("renames land with no alias: old spellings are usage errors", () => {
    expect(usageError(["add", "wolf", "alpha"], COMMANDS)).toContain("add");
    expect(usageError(["domain", "ls"], COMMANDS)).toContain("domain");
    expect(usageError(["host", "list"], COMMANDS)).toContain("host");
    expect(usageError(["sync"], COMMANDS)).toContain("sync");
    expect(usageError(["workspace", "subscribe", "alpha", "acme"], COMMANDS)).toContain("subscribe");
  });

  it("wolf add --profile worker is a usage error, not an alias for --kind", async () => {
    const r = parse(["wolf", "add", "alpha", "ranger", "--profile", "worker"], COMMANDS);
    if (r.kind !== "run") throw new Error("expected run");
    await expect(r.command.run({ ctx: buildCtx(r.flags), args: r.args, flags: r.flags, rest: [] })).rejects.toThrow(UsageError);
  });

  it("wolf add takes a positional machine and rejects the deleted flags", () => {
    const r = parse(["wolf", "add", "alpha", "ranger"], COMMANDS);
    expect(r).toMatchObject({ kind: "run", args: ["alpha", "ranger"] });
    for (const bad of ["--kind", "--runtime", "--rotate-key", "--telegram-token", "--telegram-owner", "--host"]) {
      expect(usageError(["wolf", "add", "alpha", bad, "x"], COMMANDS)).toContain(bad);
    }
  });

  it("machine verbs take the machine positionally", () => {
    expect(parse(["machine", "status", "ranger"], COMMANDS)).toMatchObject({ kind: "run", args: ["ranger"] });
    expect(parse(["machine", "logs", "ranger", "alpha", "-f"], COMMANDS)).toMatchObject({ args: ["ranger", "alpha"], flags: { follow: true } });
  });

  it("global flags reach the Ctx", () => {
    const r = parse(
      [
        "wolf",
        "ls",
        "--hub",
        "http://x",
        "--wolf",
        "alpha",
        "--workspace",
        "acme",
        "--profile",
        "remote",
        "--token",
        "t",
        "--idempotency-key",
        "k1",
        "--json",
        "-y",
      ],
      COMMANDS,
    );
    if (r.kind !== "run") throw new Error("expected run");
    expect(buildCtx(r.flags)).toEqual({
      hub: "http://x",
      wolf: "alpha",
      workspace: "acme",
      profile: "remote",
      token: "t",
      idempotencyKey: "k1",
      json: true,
      yes: true,
    });
    expect(buildCtx({}, {})).toEqual({
      json: false,
      yes: false,
      hub: undefined,
      token: undefined,
      workspace: undefined,
      wolf: undefined,
      profile: undefined,
      idempotencyKey: undefined,
    });
    // --workspace defaults to the spawning thread (wolfd sets WOLFPACK_THREAD_ID in an agent's shell); a flag wins; no thread means none
    expect(buildCtx({}, { WOLFPACK_THREAD_ID: "alpha/home" }).workspace).toBe("alpha/home");
    expect(buildCtx({ workspace: "acme" }, { WOLFPACK_THREAD_ID: "alpha/home" }).workspace).toBe("acme");
  });
});

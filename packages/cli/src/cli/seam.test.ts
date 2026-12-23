/**
 * The dispatch seam: argv in, exit code + stdout + stderr out, through the same `main` bin/wolfpack.ts calls.
 * Hub calls go to a stubbed global fetch; HOME and the token env point at a temp dir.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./main.js";

const ESC = "\x1b[";
let home: string;
let cwd0: string;
let out: string;
let err: string;
const saved: Record<string, string | undefined> = {};
const ENV = ["HOME", "NO_COLOR", "WOLFPACK_TOKEN", "WOLFPACK_TOKEN_FILE", "WOLFPACK_AGENT_RUN", "XDG_STATE_HOME", "CREDENTIALS_DIRECTORY"];

const run = async (...argv: string[]) => {
  out = "";
  err = "";
  const code = await main(argv, {
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
  });
  return code;
};
const hubReplies = (status: number, body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })),
  );
const envelope = (code: string, message: string) => ({ error: { code, message, retryable: false } });
const hub = ["--hub", "http://127.0.0.1:9", "--token", "t"];

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  for (const k of ENV) delete process.env[k];
  cwd0 = process.cwd();
  home = mkdtempSync(join(tmpdir(), "wp-seam-"));
  process.env.HOME = home;
  process.env.NO_COLOR = "1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.chdir(cwd0);
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(home, { recursive: true, force: true });
});

describe("usage errors exit 2", () => {
  it("names the unknown flag on a real verb", async () => {
    expect(await run("wolf", "ls", "--bogus")).toBe(2);
    expect(err).toBe('error: usage: unknown flag --bogus for "wolf ls"\n');
    expect(out).toBe("");
  });
  it("rejects an unknown group and the verbs that were removed", async () => {
    for (const argv of [["frobnicate"], ["sync"], ["host", "ls"]]) {
      expect(await run(...argv)).toBe(2);
      expect(err).toContain(`error: usage: unknown command "${argv[0]}"`);
    }
    expect(await run("wolf", "teleport")).toBe(2);
    expect(err).toContain('unknown verb "teleport" for "wolf"');
  });
});

describe("exit code table, end to end", () => {
  it("unauthenticated (4): a token file anyone can read is refused", async () => {
    const f = join(home, "tok");
    writeFileSync(f, "secret\n");
    chmodSync(f, 0o644);
    process.env.WOLFPACK_TOKEN_FILE = f;
    expect(await run("wolf", "ls", "--hub", "http://127.0.0.1:9")).toBe(4);
    expect(err).toContain("error: unauthenticated:");
    expect(err).toContain("chmod 600");
  });
  it("not_ready (6): a hub without the maintenance route", async () => {
    hubReplies(404, {});
    expect(await run("hub", "rebuild", "ls", ...hub)).toBe(6);
    expect(err).toContain("error: not_ready:");
  });
  it("not_found (3): a 404 that carries a hub error body keeps the hub's code, it is not not_ready", async () => {
    hubReplies(404, envelope("not_found", "no such workspace"));
    expect(await run("hub", "rebuild", "ls", ...hub)).toBe(3);
    expect(err).toBe("error: not_found: no such workspace\n");
  });
  it("conflict (5), machine_offline (8) and internal (1) from the hub's error body", async () => {
    for (const [code, exit] of [
      ["conflict", 5],
      ["machine_offline", 8],
      ["weird_thing", 1],
    ] as const) {
      hubReplies(409, { code, message: `m-${code}` });
      expect(await run("hub", "rebuild", "ls", ...hub)).toBe(exit);
      expect(err).toBe(`error: ${code}: m-${code}\n`);
    }
  });
  it("unavailable (1): an unreachable hub", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("socket exploded");
      }),
    );
    expect(await run("hub", "rebuild", "ls", ...hub)).toBe(1);
    expect(err).toBe("error: unavailable: cannot reach the hub at http://127.0.0.1:9: socket exploded\n");
  });
  it("gate_required (7): a wolf's unapproved run exits 7 and tells the owner what to do", async () => {
    const repo = mkdtempSync(join(tmpdir(), "wp-seam-repo-"));
    try {
      mkdirSync(join(repo, ".git"));
      mkdirSync(join(repo, ".wolfpack"));
      writeFileSync(join(repo, ".wolfpack", "commands.yaml"), 'commands:\n  hello:\n    description: hi\n    run: [node, -e, "1"]\n');
      process.chdir(repo);
      process.env.WOLFPACK_AGENT_RUN = "1";
      process.env.XDG_STATE_HOME = join(home, "state");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(await run("run", "hello")).toBe(7);
      expect(err).toContain("error: gate_required:");
    } finally {
      process.chdir(cwd0);
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("--json errors", () => {
  it("print the contract's error body on stderr and leave stdout empty", async () => {
    hubReplies(409, { code: "conflict", message: "stale" });
    expect(await run("hub", "rebuild", "ls", "--json", ...hub)).toBe(5);
    expect(JSON.parse(err)).toEqual({ error: { code: "conflict", message: "stale" } });
    expect(out).toBe("");
    expect(await run("wolf", "ls", "--bogus", "--json")).toBe(2);
    expect(JSON.parse(err).error.code).toBe("usage");
    expect(out).toBe("");
    // a --json after `--` belongs to the child command, not to us
    expect(await run("wolf", "ls", "--bogus", "--", "--json")).toBe(2);
    expect(err).toMatch(/^error: usage:/);
  });
});

describe("colour", () => {
  const tty = (on: boolean) => Object.defineProperty(process.stdout, "isTTY", { value: on, configurable: true });
  afterEach(() => {
    delete (process.stdout as { isTTY?: boolean }).isTTY;
  });

  it("is off under NO_COLOR and when stdout is not a terminal", async () => {
    tty(true);
    await run("wolf", "ls", "--bogus");
    expect(err).not.toContain(ESC);
    delete process.env.NO_COLOR;
    tty(false);
    await run("wolf", "ls", "--bogus");
    expect(err).not.toContain(ESC);
    await run("--help");
    expect(out).not.toContain(ESC);
  });
  it("is on for an error on a terminal without NO_COLOR", async () => {
    delete process.env.NO_COLOR;
    tty(true);
    expect(await run("wolf", "ls", "--bogus")).toBe(2);
    expect(err).toContain(ESC);
    expect(err).toContain('error: usage: unknown flag --bogus for "wolf ls"');
  });
});

describe("--help", () => {
  it("lists only the verbs the group declares", async () => {
    expect(await run("profile", "--help")).toBe(0);
    const verbs = out
      .split("\n")
      .filter((l) => l.startsWith("  profile "))
      .map((l) => l.split(/\s+/)[2]);
    expect(verbs).toEqual(["ls", "use", "rm"]);
    expect(out).not.toContain("wolf ls");
  });
});

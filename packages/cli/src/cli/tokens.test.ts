import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError } from "./errors.js";
import { lookupToken, removeToken, storeToken, type Exec, type TokenDeps } from "./tokens.js";

let dir: string;
let calls: Array<{ cmd: string; args: string[]; input?: string }>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wp-tok-"));
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stateFile = () => join(dir, "state", "wolfpack", "tokens.json");
const writeState = (mode: number) => {
  mkdirSync(join(dir, "state", "wolfpack"), { recursive: true });
  writeFileSync(stateFile(), JSON.stringify({ remote: "tok-file" }));
  chmodSync(stateFile(), mode);
};
const keychain =
  (secret: string | undefined): Exec =>
  (cmd, args, input) => {
    calls.push({ cmd, args, input });
    return secret === undefined ? { status: 44, stdout: "" } : { status: 0, stdout: `${secret}\n` };
  };
/** A keychain that remembers what `security -i` / `secret-tool store` wrote, so the read-back check passes. */
const storing = (): Exec => {
  let saved = "";
  return (cmd, args, input) => {
    calls.push({ cmd, args, input });
    if (args[0] === "-i") saved = /-w "(.*)"\n$/.exec(input ?? "")?.[1] ?? "";
    else if (args[0] === "store") saved = input ?? "";
    return { status: 0, stdout: `${saved}\n` };
  };
};
const deps = (over: Partial<TokenDeps> = {}): TokenDeps => ({
  env: { XDG_STATE_HOME: join(dir, "state") },
  home: dir,
  platform: "darwin",
  exec: keychain(undefined),
  ...over,
});

describe("lookupToken order", () => {
  it("takes each source in the 0004 order, first hit wins", () => {
    writeState(0o600);
    mkdirSync(join(dir, "creds"));
    writeFileSync(join(dir, "creds", "wolfpack-token"), "tok-cred\n");
    writeFileSync(join(dir, "tokfile"), "tok-tokfile\n", { mode: 0o600 });
    const env = { XDG_STATE_HOME: join(dir, "state"), CREDENTIALS_DIRECTORY: join(dir, "creds"), WOLFPACK_TOKEN: "tok-env" };
    const d = deps({ env, exec: keychain("tok-keychain") });
    expect(lookupToken(d, { flag: "tok-flag", key: "remote" })).toEqual({ token: "tok-flag", source: "flag" });
    // a credential beats WOLFPACK_TOKEN (0004)
    expect(lookupToken(d, { key: "remote" })).toEqual({ token: "tok-cred", source: "credential" });
    const noCred = { ...env, CREDENTIALS_DIRECTORY: undefined };
    expect(lookupToken(deps({ env: { ...noCred, WOLFPACK_TOKEN_FILE: join(dir, "tokfile") }, exec: keychain("tok-keychain") }), { key: "remote" })).toEqual({
      token: "tok-tokfile",
      source: "token-file",
    });
    expect(lookupToken(deps({ env: noCred, exec: keychain("tok-keychain") }), { key: "remote" })).toEqual({ token: "tok-env", source: "env" });
    const noEnv = { ...noCred, WOLFPACK_TOKEN: undefined };
    expect(lookupToken(deps({ env: noEnv, exec: keychain("tok-keychain") }), { key: "remote" })).toEqual({ token: "tok-keychain", source: "keychain" });
    expect(calls[0]).toEqual({ cmd: "security", args: ["find-generic-password", "-s", "wolfpack", "-a", "remote", "-w"], input: undefined });
    expect(lookupToken(deps({ env: noEnv }), { key: "remote" })).toEqual({ token: "tok-file", source: "file" });
    expect(lookupToken(deps({ env: noEnv }), { key: "other" })).toBeUndefined();
  });

  it("refuses a token file with group or world permissions", () => {
    writeState(0o644);
    expect(() => lookupToken(deps(), { key: "remote" })).toThrow(CliError);
    expect(() => lookupToken(deps(), { key: "remote" })).toThrow(/permissions.*chmod 600/);
  });

  it("does not call secret-tool on Linux without a session bus", () => {
    const exec = keychain("tok-keychain");
    expect(lookupToken(deps({ platform: "linux", exec }), { key: "remote" })).toBeUndefined();
    expect(calls).toEqual([]);
    const env = { XDG_STATE_HOME: join(dir, "state"), DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" };
    expect(lookupToken(deps({ platform: "linux", env, exec }), { key: "remote" })).toEqual({ token: "tok-keychain", source: "keychain" });
    expect(calls[0]).toMatchObject({ cmd: "secret-tool", args: ["lookup", "service", "wolfpack", "account", "remote"] });
  });
});

describe("storeToken", () => {
  it("keeps the secret off argv when storing in the macOS keychain", () => {
    const where = storeToken(deps({ exec: storing() }), "remote", "s3cret-token");
    expect(where).toBe("keychain");
    expect(JSON.stringify(calls.map((c) => [c.cmd, c.args]))).not.toContain("s3cret-token");
    expect(calls[0]).toEqual({ cmd: "security", args: ["-i"], input: 'add-generic-password -U -s "wolfpack" -a "remote" -w "s3cret-token"\n' });
  });

  it("keeps the secret off argv with secret-tool on Linux (stdin)", () => {
    const env = { XDG_STATE_HOME: join(dir, "state"), DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" };
    expect(storeToken(deps({ platform: "linux", env, exec: storing() }), "remote", "s3cret-token")).toBe("keychain");
    expect(calls[0]).toMatchObject({ cmd: "secret-tool", input: "s3cret-token" });
    expect(JSON.stringify(calls[0]!.args)).not.toContain("s3cret-token");
  });

  it("falls back to a 0600 file in a 0700 dir when there is no keychain", () => {
    expect(storeToken(deps({ platform: "linux" }), "remote", "tok-x")).toBe("file");
    expect(statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "state", "wolfpack")).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toEqual({ remote: "tok-x" });
  });
});

describe("token file hardening", () => {
  it("accepts a symlinked WOLFPACK_TOKEN_FILE (secret mounts) but refuses a symlinked tokens.json and a 0640 file", () => {
    writeFileSync(join(dir, "real"), "tok-link\n", { mode: 0o600 });
    symlinkSync(join(dir, "real"), join(dir, "link"));
    const env = { XDG_STATE_HOME: join(dir, "state"), WOLFPACK_TOKEN_FILE: join(dir, "link") };
    expect(lookupToken(deps({ env }), { key: "remote" })).toEqual({ token: "tok-link", source: "token-file" });
    writeFileSync(join(dir, "loose"), "tok\n", { mode: 0o640 });
    chmodSync(join(dir, "loose"), 0o640);
    symlinkSync(join(dir, "loose"), join(dir, "loose-link"));
    expect(() => lookupToken(deps({ env: { ...env, WOLFPACK_TOKEN_FILE: join(dir, "loose-link") } }), { key: "remote" })).toThrow(/chmod 600/);
    mkdirSync(join(dir, "state", "wolfpack"), { recursive: true });
    symlinkSync(join(dir, "real"), stateFile());
    expect(() => lookupToken(deps(), { key: "remote" })).toThrow(CliError);
    rmSync(stateFile());
    writeState(0o640);
    expect(() => lookupToken(deps(), { key: "remote" })).toThrow(/chmod 600/);
  });

  it("refuses a store owned by another user", () => {
    writeState(0o600);
    expect(() => lookupToken(deps({ uid: (process.getuid?.() ?? 0) + 1 }), { key: "remote" })).toThrow(/owned/);
  });
});

describe("storeToken safety", () => {
  it("never sends quote, backslash, newline or NUL values to `security -i`; they land in the 0600 file", () => {
    for (const bad of ['a"b', "a\\b", "a\nb", "a\0b"]) {
      calls = [];
      expect(storeToken(deps({ exec: storing() }), "remote", bad)).toBe("file");
      expect(calls.filter((c) => c.args[0] === "-i")).toEqual([]);
      expect(JSON.parse(readFileSync(stateFile(), "utf8")).remote).toBe(bad);
    }
    expect(statSync(stateFile()).mode & 0o777).toBe(0o600);
  });

  it("falls back to the file when the keychain write cannot be read back", () => {
    const exec: Exec = (cmd, args, input) => {
      calls.push({ cmd, args, input });
      return args[0] === "-i" ? { status: 0, stdout: "" } : { status: 44, stdout: "" };
    };
    expect(storeToken(deps({ exec }), "remote", "tok-y")).toBe("file");
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toEqual({ remote: "tok-y" });
  });

  it("tightens a looser state dir to 0700", () => {
    mkdirSync(join(dir, "state", "wolfpack"), { recursive: true });
    chmodSync(join(dir, "state", "wolfpack"), 0o755);
    storeToken(deps({ platform: "linux" }), "remote", "tok-x");
    expect(statSync(join(dir, "state", "wolfpack")).mode & 0o777).toBe(0o700);
  });
});

describe("removeToken", () => {
  it("reports instead of throwing when the store is loose, after the keychain delete", () => {
    writeState(0o644);
    const r = removeToken(deps({ exec: keychain("") }), "remote");
    expect(calls[0]!.args[0]).toBe("delete-generic-password");
    expect(r.warning).toMatch(/permissions/);
  });

  it("drops the key from a good store", () => {
    writeState(0o600);
    expect(removeToken(deps({ platform: "linux" }), "remote")).toEqual({});
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toEqual({});
  });
});

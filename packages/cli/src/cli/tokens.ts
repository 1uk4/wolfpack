/**
 * Token lookup and storage (07 §6, decisions/0004). First hit wins:
 *   1. --token
 *   2. systemd credential `$CREDENTIALS_DIRECTORY/wolfpack-token`, or the file named by WOLFPACK_TOKEN_FILE
 *   3. WOLFPACK_TOKEN
 *   4. OS keychain: `security` on macOS; `secret-tool` on Linux only when DBUS_SESSION_BUS_ADDRESS is set
 *   5. $XDG_STATE_HOME/wolfpack/tokens.json (default ~/.local/state), refused unless mode is 0600
 * `key` is the profile name, or the hub URL when --hub was given.
 *
 * A token never goes on a command line. Keychain reads put the token on the tool's stdout only. Keychain writes use stdin:
 * `security -i` reads `add-generic-password ... -w "<token>"` from stdin (so argv is just `security -i`), and
 * `secret-tool store` reads the secret from stdin. Callers never print the returned token; show `source` instead.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors.js";
import { ensurePrivateDir, readOwnedPrivateFile, writeFileAtomic } from "./fs-safe.js";

/** The systemd credential name: `LoadCredential=wolfpack-token:<file>` makes `$CREDENTIALS_DIRECTORY/wolfpack-token`. */
const CREDENTIAL_NAME = "wolfpack-token";
const SERVICE = "wolfpack";

export type TokenSource = "flag" | "credential" | "token-file" | "env" | "keychain" | "file";
export interface FoundToken {
  token: string;
  source: TokenSource;
}
export type Exec = (cmd: string, args: string[], input?: string) => { status: number; stdout: string };
export interface TokenDeps {
  env: Record<string, string | undefined>;
  home: string;
  platform: NodeJS.Platform;
  exec: Exec;
  /** Expected owner of token files; defaults to the current uid. Injected in tests. */
  uid?: number;
}

export const realExec: Exec = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
  return { status: r.status ?? 1, stdout: r.stdout ?? "" };
};

const stateFile = (d: TokenDeps): string => path.join(d.env.XDG_STATE_HOME || path.join(d.home, ".local", "state"), "wolfpack", "tokens.json");

function readPrivate(d: TokenDeps, file: string, followConfiguredSymlink = false): string | undefined {
  try {
    return readOwnedPrivateFile(file, d.uid ?? process.getuid?.(), followConfiguredSymlink);
  } catch (e) {
    throw new CliError("unauthenticated", (e as Error).message);
  }
}

/** The explicitly configured WOLFPACK_TOKEN_FILE may be a symlink (secret mounts); the target is still checked. */
function readSecretFile(d: TokenDeps, file: string): string | undefined {
  return readPrivate(d, file, true)?.trim() || undefined;
}

function readStore(d: TokenDeps, file: string): Record<string, string> {
  const text = readPrivate(d, file);
  if (text === undefined) return {};
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === "string")) as Record<string, string>;
  } catch {
    throw new CliError("failed", `${file} is not valid JSON`);
  }
}

const keychainKind = (d: TokenDeps): "security" | "secret-tool" | undefined =>
  d.platform === "darwin" ? "security" : d.platform === "linux" && d.env.DBUS_SESSION_BUS_ADDRESS ? "secret-tool" : undefined;

export function lookupToken(d: TokenDeps, opts: { flag?: string; key: string }): FoundToken | undefined {
  if (opts.flag) return { token: opts.flag, source: "flag" };

  if (d.env.CREDENTIALS_DIRECTORY) {
    try {
      const t = fs.readFileSync(path.join(d.env.CREDENTIALS_DIRECTORY, CREDENTIAL_NAME), "utf8").trim();
      if (t) return { token: t, source: "credential" };
    } catch {
      /* no such credential */
    }
  }
  if (d.env.WOLFPACK_TOKEN_FILE) {
    const t = readSecretFile(d, d.env.WOLFPACK_TOKEN_FILE);
    if (t) return { token: t, source: "token-file" };
  }
  if (d.env.WOLFPACK_TOKEN) return { token: d.env.WOLFPACK_TOKEN, source: "env" };

  const kind = keychainKind(d);
  if (kind) {
    const r =
      kind === "security"
        ? d.exec("security", ["find-generic-password", "-s", SERVICE, "-a", opts.key, "-w"])
        : d.exec("secret-tool", ["lookup", "service", SERVICE, "account", opts.key]);
    const t = r.stdout.trim();
    if (r.status === 0 && t) return { token: t, source: "keychain" };
  }

  const t = readStore(d, stateFile(d))[opts.key];
  return t ? { token: t, source: "file" } : undefined;
}

/** `security -i` takes one command per line, so any control character (or quote/backslash) could change the command. */
// oxlint-disable-next-line no-control-regex
const SAFE_FOR_SECURITY = (v: string): boolean => !/["\\\u0000-\u001f\u007f]/.test(v);

function keychainRead(d: TokenDeps, kind: "security" | "secret-tool", key: string): string {
  const r =
    kind === "security"
      ? d.exec("security", ["find-generic-password", "-s", SERVICE, "-a", key, "-w"])
      : d.exec("secret-tool", ["lookup", "service", SERVICE, "account", key]);
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, "") : "";
}

/** Store in the keychain when there is one and it accepts (and returns) the write, else the 0600 file. Returns where it went. */
export function storeToken(d: TokenDeps, key: string, token: string): "keychain" | "file" {
  const kind = keychainKind(d);
  if (kind === "security" && SAFE_FOR_SECURITY(key) && SAFE_FOR_SECURITY(token)) {
    // `-i` reads the command from stdin, so the token is not in argv (visible to `ps`).
    const r = d.exec("security", ["-i"], `add-generic-password -U -s "${SERVICE}" -a "${key}" -w "${token}"\n`);
    if (r.status === 0 && keychainRead(d, kind, key) === token) return "keychain";
  } else if (kind === "secret-tool" && !token.includes("\0")) {
    const r = d.exec("secret-tool", ["store", "--label", SERVICE, "service", SERVICE, "account", key], token);
    if (r.status === 0 && keychainRead(d, kind, key) === token) return "keychain";
  }
  const file = stateFile(d);
  ensurePrivateDir(path.dirname(file));
  const all = readStore(d, file);
  all[key] = token;
  writeFileAtomic(file, JSON.stringify(all, null, 2) + "\n");
  return "file";
}

/** Best effort: drop a profile's stored token from the keychain and the file. A bad store is reported, not thrown. */
export function removeToken(d: TokenDeps, key: string): { warning?: string } {
  const kind = keychainKind(d);
  if (kind === "security") d.exec("security", ["delete-generic-password", "-s", SERVICE, "-a", key]);
  else if (kind === "secret-tool") d.exec("secret-tool", ["clear", "service", SERVICE, "account", key]);
  const file = stateFile(d);
  try {
    const all = readStore(d, file);
    if (key in all) {
      delete all[key];
      writeFileAtomic(file, JSON.stringify(all, null, 2) + "\n");
    }
  } catch (e) {
    return { warning: `the keychain entry was removed, but ${(e as Error).message}` };
  }
  return {};
}

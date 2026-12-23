/** Shared by `wolfpack up` and `wolfpack doctor`: the ports a local pack binds, the .env reader, the port probe (work-wolfpack-oi44X7Z). */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { CliError } from "../cli/errors.js";

export const DEFAULT_WOLFD_PORT = 3141;
export const DEFAULT_CONSOLE_PORT = 3300;

/** The one port parser for `up` and `doctor`: undefined/empty gives the default, anything else must be an integer 1-65535. */
export function parsePort(name: string, v: unknown, dflt: number): number {
  const n = v === undefined || v === "" ? dflt : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new CliError("usage", `${name}: "${String(v)}" is not a port (1-65535)`);
  return n;
}

/** The ports `up` binds when no flag is given: defaults, or WOLFPACK_UP_WOLFD_PORT / WOLFPACK_UP_CONSOLE_PORT. Throws on a bad value. */
export function localPackPorts(env: Record<string, string | undefined>): { wolfd: number; console: number } {
  return {
    wolfd: parsePort("WOLFPACK_UP_WOLFD_PORT", env.WOLFPACK_UP_WOLFD_PORT, DEFAULT_WOLFD_PORT),
    console: parsePort("WOLFPACK_UP_CONSOLE_PORT", env.WOLFPACK_UP_CONSOLE_PORT, DEFAULT_CONSOLE_PORT),
  };
}

/** The checkout root: the nearest parent of `from` holding pnpm-workspace.yaml (works from dist/ and src/). */
export function findRepoRoot(from: string): string {
  let d = from;
  for (;;) {
    if (fs.existsSync(path.join(d, "pnpm-workspace.yaml"))) return d;
    const up = path.dirname(d);
    if (up === d) throw new CliError("not_ready", "cannot find the wolfpack checkout (pnpm-workspace.yaml)");
    d = up;
  }
}

/** The value of KEY in .env text, or undefined when absent or empty. Handles `export`, single/double quotes, CRLF; the last assignment wins. */
export function readEnvKey(content: string, key: string): string | undefined {
  let found: string | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const m = new RegExp(`^\\s*(?:export\\s+)?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(.*?)\\s*$`).exec(raw);
    if (m) found = m[1]!.replace(/^(['"])(.*)\1$/, "$2").trim() || undefined;
  }
  return found;
}

const canListen = (port: number, host?: string): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    const done = () => s.close(() => resolve(true));
    if (host) s.listen(port, host, done);
    else s.listen(port, done);
  });

/** True when nothing listens on the port on any address (wildcard :: / 0.0.0.0 as well as 127.0.0.1). */
export async function portFree(port: number): Promise<boolean> {
  return (await canListen(port)) && (await canListen(port, "127.0.0.1"));
}

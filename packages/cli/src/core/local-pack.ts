/** Shared by `wolfpack up` and `wolfpack doctor`: the ports a local pack binds, the .env reader, the port probe (work-wolfpack-oi44X7Z). */
import net from "node:net";

export const DEFAULT_WOLFD_PORT = 3141;
export const DEFAULT_CONSOLE_PORT = 3300;

/** The ports `up` binds when no flag is given: defaults, or WOLFPACK_UP_WOLFD_PORT / WOLFPACK_UP_CONSOLE_PORT. */
export function localPackPorts(env: Record<string, string | undefined>): { wolfd: number; console: number } {
  const p = (v: string | undefined, d: number) => (v && Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535 ? Number(v) : d);
  return { wolfd: p(env.WOLFPACK_UP_WOLFD_PORT, DEFAULT_WOLFD_PORT), console: p(env.WOLFPACK_UP_CONSOLE_PORT, DEFAULT_CONSOLE_PORT) };
}

/** The value of KEY in .env text, or undefined when absent or empty. Handles `export`, single/double quotes, CRLF; the last assignment wins. */
export function readEnvKey(content: string, key: string): string | undefined {
  let found: string | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const m = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`).exec(raw);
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

/** Unix-socket helpers for wolfd: liveness probe + stale-socket cleanup. */
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";

/** GET /v1/wolves on the unix socket at `path`. Only "gone" (nobody listening) makes the socket safe to remove; "silent" may be a busy wolfd. */
export function probeSocket(path: string, timeoutMs = 1000): Promise<"live" | "gone" | "silent"> {
  return new Promise((resolve) => {
    const req = request({ socketPath: path, path: "/v1/wolves", method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 ? "live" : "silent");
    });
    req.on("timeout", () => req.destroy());
    req.on("error", (e: NodeJS.ErrnoException) => resolve(["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(e.code ?? "") ? "gone" : "silent"));
    req.end();
  });
}

/**
 * Make `path` bindable: create its dir (0700); a socket file there is removed only when nothing listens on it, otherwise
 * refuse (another wolfd owns this wolf, or may).
 */
export async function prepareSocketPath(path: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path)) return;
  const probe = await probeSocket(path);
  if (probe === "live") throw new Error(`another wolfd is already serving on ${path}`);
  if (probe === "silent") throw new Error(`the socket ${path} did not answer; another wolfd may still be serving it, so it is left in place`);
  rmSync(path, { force: true });
}

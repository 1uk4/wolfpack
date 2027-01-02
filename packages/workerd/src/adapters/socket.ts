import { request } from "node:http";
import { type SocketHost, refusedSocket } from "@wolfpack/engine/socket-owner";

/** Upstream strings are `http://host:port` (TCP) or `unix:<path>` (socket). */
export const UNIX_PREFIX = "unix:";
export const socketOf = (upstream: string): string | undefined => (upstream.startsWith(UNIX_PREFIX) ? upstream.slice(UNIX_PREFIX.length) : undefined);

/** GET /v1/wolves on the unix socket at `path`. Only "gone" (nobody listening) makes the socket safe to remove; "silent" may be a busy wolfd. */
export function probeSocket(
  path: string,
  timeoutMs = 1000,
  onSilent?: (reason: string, pids: string[]) => void,
  host?: SocketHost,
): Promise<"live" | "gone" | "silent"> {
  return new Promise((resolve) => {
    let timedOut = false;
    const silent = (reason: string, pids: string[] = []) => {
      onSilent?.(reason, pids);
      resolve("silent");
    };
    const req = request({ socketPath: path, path: "/v1/wolves", method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      if (res.statusCode === 200) resolve("live");
      else silent(`status ${res.statusCode}`);
    });
    req.on("timeout", () => {
      timedOut = true;
      req.destroy();
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "ECONNREFUSED")
        refusedSocket(path, host).then(
          ({ gone, pids }) => (gone ? resolve("gone") : silent("ECONNREFUSED", pids)),
          () => silent("ECONNREFUSED"),
        );
      else if (e.code === "ENOENT" || e.code === "ENOTSOCK") resolve("gone");
      else silent(timedOut ? "timeout" : (e.code ?? e.message));
    });
    req.end();
  });
}

/** The message of wolfd's error envelope, as ": <message>" (empty when the body has none). */
function errorMessage(buf: string): string {
  try {
    const m = (JSON.parse(buf) as { error?: { message?: unknown } }).error?.message;
    return typeof m === "string" ? `: ${m}` : "";
  } catch {
    return "";
  }
}

/** POST (or `method`) a JSON body to <path> on an upstream (TCP or unix) and parse the JSON answer. A status of 400 or more rejects with the status in the message, followed by wolfd's own error message when the body carries one. */
export function postJson(upstream: string, path: string, body: unknown, timeoutMs: number, method = "POST"): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = socketOf(upstream);
    const target = sock ? { socketPath: sock } : { hostname: new URL(upstream).hostname, port: new URL(upstream).port };
    const payload = JSON.stringify(body);
    const req = request(
      { ...target, path, method, timeout: timeoutMs, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } },
      (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (buf += d));
        res.on("end", () => {
          if ((res.statusCode ?? 500) >= 400) return reject(new Error(`wolfd answered ${res.statusCode}${errorMessage(buf)}`));
          try {
            resolve(JSON.parse(buf));
          } catch (e) {
            reject(e);
          }
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(payload);
  });
}

/** GET <path> on an upstream (TCP or unix) and parse the JSON body. A status of 400 or more, or a body over `maxBytes`, rejects. */
export function getJson(upstream: string, path: string, timeoutMs: number, maxBytes = Infinity, headers: Record<string, string> = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = socketOf(upstream);
    const target = sock ? { socketPath: sock } : { hostname: new URL(upstream).hostname, port: new URL(upstream).port };
    const req = request({ ...target, path, headers, method: "GET", timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        buf += d;
        if (buf.length > maxBytes) req.destroy(new Error("answer too large"));
      });
      res.on("end", () => {
        if ((res.statusCode ?? 500) >= 400) return reject(new Error(`wolfd answered ${res.statusCode}${errorMessage(buf)}`));
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          reject(e);
        }
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

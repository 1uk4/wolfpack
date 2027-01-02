import { rmSync } from "node:fs";
import net from "node:net";
import type { Reply } from "./service.js";
import { REFUSAL } from "./refusal.js";

const MAX_CONNECTIONS = 32;
const MAX_PENDING = 16;
const MAX_UNREAD_BYTES = 1024 * 1024;
const IDLE_MS = 10_000;

export interface SocketOptions {
  maxLine: number;
  maxHeldBytes?: number;
  /** Replies not yet taken by their readers, over all connections of this socket. One reply alone may be larger. */
  maxUnreadBytes?: number;
  unreadMs?: number;
  handle: (message: unknown) => Promise<Reply>;
}

interface Held {
  bytes: number;
  unread: number;
}

function connection(
  c: net.Socket,
  { maxLine, handle, maxHeldBytes = Infinity, maxUnreadBytes = Infinity, unreadMs = IDLE_MS }: SocketOptions,
  held: Held,
): void {
  let buffer = Buffer.alloc(0);
  let chain = Promise.resolve();
  let pending = 0;
  let dead = false;
  let unread = 0;
  let stalled: NodeJS.Timeout | undefined;
  // Not the idle timeout: a byte sent now and then would put that off for good.
  const awaitReader = () => {
    clearTimeout(stalled);
    stalled = unread ? setTimeout(() => c.destroy(), unreadMs).unref() : undefined;
  };
  const reply = (value: Reply) => {
    if (!c.writable) return;
    const line = Buffer.from(`${JSON.stringify(value)}\n`);
    if (c.writableLength > MAX_UNREAD_BYTES || (held.unread && held.unread + line.length > maxUnreadBytes)) return void c.destroy();
    held.unread += line.length;
    unread += line.length;
    if (!stalled) awaitReader();
    c.write(line, () => {
      if (c.destroyed) return;
      held.unread -= line.length;
      unread -= line.length;
      awaitReader();
    });
  };
  c.on("close", () => {
    clearTimeout(stalled);
    held.unread -= unread;
    unread = 0;
  });
  const drop = (error: string) => {
    dead = true;
    buffer = Buffer.alloc(0);
    reply({ ok: false, error });
    c.end();
    setTimeout(() => c.destroy(), 500).unref();
  };
  const answer = async (line: Buffer) => {
    if (c.destroyed || !c.writable) return;
    let message: unknown;
    try {
      message = JSON.parse(line.toString("utf8"));
    } catch {
      return reply({ ok: false, error: "bad request" });
    }
    reply(await handle(message));
  };
  c.on("error", () => {});
  c.setTimeout(IDLE_MS, () => {
    if (pending === 0) c.destroy();
  });
  c.on("data", (chunk: Buffer) => {
    if (dead) return;
    buffer = Buffer.concat([buffer, chunk]);
    for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10)) {
      const line = buffer.subarray(0, end);
      buffer = buffer.subarray(end + 1);
      if (line.length > maxLine) return drop("too large");
      if (++pending > MAX_PENDING || held.bytes + line.length > maxHeldBytes) return drop("too many requests");
      held.bytes += line.length;
      chain = chain
        .then(() => answer(line))
        .catch(() => reply({ ok: false, error: REFUSAL.internal }))
        .finally(() => {
          pending--;
          held.bytes -= line.length;
        });
    }
    if (buffer.length > maxLine) drop("too large");
  });
}

export function isAnswering(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(path);
    c.on("connect", () => {
      c.destroy();
      resolve(true);
    });
    c.on("error", () => resolve(false));
  });
}

function serverOf(options: SocketOptions, reject: (error: Error) => void): net.Server {
  const held = { bytes: 0, unread: 0 };
  const server = net.createServer((c) => connection(c, options, held));
  server.maxConnections = MAX_CONNECTIONS;
  // Stays for good: an unhandled server error would take every other socket down with it.
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (!server.listening) reject(error);
    else console.error(`helper: socket error ${error.code}`);
  });
  return server;
}

/** Replaces a stale socket file. The caller sets the umask, so the socket is never open to others before its mode is set. */
export function listen(path: string, options: SocketOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = serverOf(options, reject);
    rmSync(path, { force: true });
    server.listen(path, () => resolve());
  });
}

/** Serves a unix socket that is already listening, as systemd passes one in. Who may open it is up to whoever made it. */
export function listenPassed(fd: number, options: SocketOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const unfit = () => reject(new Error(`descriptor ${fd} is not a listening unix socket`));
    const server = serverOf(options, unfit);
    server.listen({ fd }, () => {
      if (server.address() === null) return resolve();
      server.close();
      unfit();
    });
  });
}

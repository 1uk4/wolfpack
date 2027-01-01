import { randomBytes } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Probe } from "../probe.js";

const CHANNEL = "wolfpack:hub.request";
const ID = /^[A-Za-z0-9_.:~/-]{1,80}$/;

interface Published {
  req: IncomingMessage;
  res: ServerResponse;
  m: "method" | { route: { path: string }; params: Record<string, string> } | undefined;
}

export const hubRequests: Probe = (emit) => {
  const on = (message: unknown) => {
    const { req, res, m } = message as Published;
    const t = Date.now();
    const from = performance.now();
    const trace = randomBytes(8).toString("hex");
    res.setHeader("server-timing", `trace;desc="${trace}"`);
    let bytes = 0;
    const counted = <F extends (...args: never[]) => unknown>(send: F) =>
      function (this: unknown, ...args: unknown[]) {
        const [chunk, encoding] = args;
        if (typeof chunk === "string") bytes += Buffer.byteLength(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : undefined);
        else if (chunk instanceof Uint8Array) bytes += chunk.byteLength;
        return Reflect.apply(send, this, args);
      } as unknown as F;
    res.write = counted(res.write);
    res.end = counted(res.end);
    res.once("close", () => {
      const route = typeof m === "object" ? m.route.path : undefined;
      const thread = typeof m === "object" && route!.startsWith("/v1/threads/:id") ? m.params.id : undefined;
      const msg = req.headers["idempotency-key"];
      const ids = {
        ...(thread && ID.test(thread) ? { thread } : {}),
        ...(typeof msg === "string" && ID.test(msg) ? { msg } : {}),
      };
      emit({ t, kind: "span", name: "request", ms: performance.now() - from, bytes, trace, ids, ...(route ? { tags: { route } } : {}) });
    });
  };
  subscribe(CHANNEL, on);
  return { stop: () => void unsubscribe(CHANNEL, on) };
};

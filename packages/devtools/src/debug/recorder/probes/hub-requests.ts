import { createHash, type Hash, randomBytes } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Probe } from "../probe.js";

const CHANNEL = "wolfpack:hub.request";
const ID = /^[A-Za-z0-9_.:~/-]{1,80}$/;
const MAX_ANSWERS = 5000;

function quietly(run: () => void): void {
  try {
    run();
  } catch {}
}

interface Published {
  req: IncomingMessage;
  res: ServerResponse;
  m: "method" | { route: { path: string }; params: Record<string, string> } | undefined;
}

export const hubRequests: Probe = (emit) => {
  const answers = new Map<string, string>();
  let hashing = 0;
  const digest = (hash: Hash, chunk: string | Uint8Array, encoding?: BufferEncoding) => {
    const from = performance.now();
    if (typeof chunk === "string") hash.update(chunk, encoding ?? "utf8");
    else hash.update(chunk);
    hashing += performance.now() - from;
  };
  const watch = (message: unknown) => {
    const { req, res, m } = message as Published;
    const t = Date.now();
    const from = performance.now();
    const trace = randomBytes(8).toString("hex");
    if (!res.headersSent) res.setHeader("server-timing", `trace;desc="${trace}"`);
    let bytes = 0;
    let closed = false;
    const body = createHash("sha256");
    const asked = createHash("sha256")
      .update(`${req.url}\n${req.headers.authorization ?? ""}`)
      .digest("hex");
    const counted = <F extends (...args: never[]) => unknown>(send: F) =>
      function (this: unknown, ...args: unknown[]) {
        const [chunk, encoding] = args;
        if (!closed)
          quietly(() => {
            const named = typeof encoding === "string" ? (encoding as BufferEncoding) : undefined;
            if (typeof chunk === "string") bytes += Buffer.byteLength(chunk, named);
            else if (chunk instanceof Uint8Array) bytes += chunk.byteLength;
            if (typeof chunk === "string" || chunk instanceof Uint8Array) digest(body, chunk, named);
          });
        return Reflect.apply(send, this, args);
      } as unknown as F;
    res.write = counted(res.write);
    res.end = counted(res.end);
    const report = () => {
      const route = typeof m === "object" ? m.route.path : undefined;
      const thread = typeof m === "object" && route!.startsWith("/v1/threads/:id") ? m.params.id : undefined;
      const msg = req.headers["idempotency-key"];
      const ids = {
        ...(thread && ID.test(thread) ? { thread } : {}),
        ...(typeof msg === "string" && ID.test(msg) ? { msg } : {}),
      };
      const tags = { ...(route ? { route } : {}), ...(req.method ? { stage: req.method } : {}) };
      emit({ t, kind: "span", name: "request", ms: performance.now() - from, bytes, trace, ids, tags });
      if (req.method !== "GET" || res.statusCode !== 200) return;
      const answer = body.digest("hex");
      if (answers.get(asked) === answer) emit({ t, kind: "count", name: "response.unchanged", bytes, trace, tags });
      if (answers.size >= MAX_ANSWERS) answers.clear();
      answers.set(asked, answer);
    };
    res.once("close", () => {
      closed = true;
      quietly(report);
    });
  };
  const on = (message: unknown) => quietly(() => watch(message));
  subscribe(CHANNEL, on);
  return {
    flush() {
      if (hashing) emit({ t: Date.now(), kind: "sample", name: "recorder.cost", ms: hashing });
      hashing = 0;
    },
    stop: () => void unsubscribe(CHANNEL, on),
  };
};

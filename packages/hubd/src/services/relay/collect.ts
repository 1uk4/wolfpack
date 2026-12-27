import type { ServerResponse } from "node:http";
import { type LinkFrame } from "@wolfpack/protocol";
import { FANOUT_CONCURRENCY, COLLECT_MAX_BYTES } from "./context.js";
import type { Collector, CollectResult, ThreadListEntry, RelayCtx } from "./context.js";
import { encodeUnavailable } from "./errors.js";

export function createCollect(ctx: RelayCtx) {
  const { o, headTimeoutMs, collectors, bump } = ctx;

  // ---- hub-made buffered requests (cross-wolf list)
  function onCollectFrame(hostId: string, epoch: number, f: Extract<LinkFrame, { t: "res" | "chunk" | "end" | "rerr" }>): void {
    const c = collectors.get(f.id);
    if (!c || c.hostId !== hostId || c.epoch !== epoch) return;
    if (f.t === "res") {
      c.status = f.status;
      // The head arrived: the same limit now bounds the body, so a wolf that stalls mid-answer cannot hold a read (or a fan-out slot) open.
      clearTimeout(c.timer);
      c.timer = setTimeout(() => {
        if (o.link.epoch(hostId) === epoch) o.link.sendToHost(hostId, { t: "cancel", id: f.id });
        c.settle({ ok: false, code: "machine_timeout", message: "answer stalled mid-body" });
      }, headTimeoutMs);
      c.timer.unref();
      return;
    }
    if (f.t === "chunk") {
      const buf = f.enc === "utf8" ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      c.size += buf.length;
      if (c.size > COLLECT_MAX_BYTES) {
        o.link.sendToHost(hostId, { t: "cancel", id: f.id });
        return c.settle({ ok: false, code: "error", message: "answer too large" });
      }
      c.chunks.push(buf);
      return;
    }
    if (f.t === "end")
      return c.settle(
        c.status === undefined
          ? { ok: false, code: "error", message: "ended without a response" }
          : { ok: true, status: c.status, body: Buffer.concat(c.chunks) },
      );
    c.settle({ ok: false, code: "error", message: `failed: ${f.code}` });
  }

  function call(hostId: string, wolf: string, path: string): Promise<CollectResult> {
    const epoch = o.link.epoch(hostId);
    if (epoch === undefined || o.link.presence(hostId) !== "online")
      return Promise.resolve({ ok: false, code: "offline", message: `host ${hostId} is ${o.link.presence(hostId)}` });
    return new Promise((resolve) => {
      const id = `h-${ctx.nextId()}`;
      const c: Collector = {
        hostId,
        epoch,
        chunks: [],
        size: 0,
        settle: (r) => {
          if (!collectors.delete(id)) return;
          clearTimeout(c.timer);
          bump(hostId, -1);
          resolve(r);
        },
      };
      collectors.set(id, c);
      bump(hostId, 1);
      c.timer = setTimeout(() => {
        if (o.link.epoch(hostId) === epoch) o.link.sendToHost(hostId, { t: "cancel", id });
        c.settle({ ok: false, code: "machine_timeout", message: `wolf ${wolf} did not answer in time` });
      }, headTimeoutMs);
      c.timer.unref();
      if (!o.link.sendToHost(hostId, { t: "req", id, method: "GET", path, headers: { accept: "application/json" }, wolf }))
        c.settle({ ok: false, code: "offline", message: `host ${hostId} is ${o.link.presence(hostId)}` });
    });
  }

  async function listThreads(res: ServerResponse, search: URLSearchParams): Promise<void> {
    const wolves = (o.registry.list("wolves") as Array<{ name: string; host?: string; status?: string }>).filter((w) => w.status !== "retired");
    const unavailable: ThreadListEntry[] = [];
    const qs = new URLSearchParams(search);
    qs.delete("wolf");
    const query = qs.toString();
    const todo: Array<{ name: string; host: string }> = [];
    for (const w of wolves) {
      const presence = w.host ? o.link.presence(w.host) : "offline";
      if (!w.host || presence !== "online") unavailable.push({ wolf: w.name, presence: presence === "asleep" ? "asleep" : "offline" });
      else todo.push({ name: w.name, host: w.host });
    }
    const answers: unknown[][] = todo.map(() => []); // per wolf, merged in registry order whatever the arrival order
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const at = next++;
        const w = todo[at]!;
        // workerd's proxy routes /v1/threads by ?wolf= (proxy.ts wolfForRoute) and answers 404 "unknown wolf" without it.
        const r = await call(w.host, w.name, `/v1/threads?${query ? `${query}&` : ""}wolf=${encodeURIComponent(w.name)}`);
        if (!r.ok) {
          unavailable.push(r.code === "offline" ? { wolf: w.name, presence: "offline" } : { wolf: w.name, presence: "online", error: r.message.slice(0, 200) });
          continue;
        }
        try {
          // A wolf answers the v1 page {items,next}; an older wolfd still answers {threads} (until every machine runs dbGLqeS step 3).
          const body = JSON.parse(r.body.toString("utf8")) as { items?: unknown; threads?: unknown };
          const list = Array.isArray(body.items) ? body.items : body.threads;
          if (r.status !== 200 || !Array.isArray(list)) throw new Error(`status ${r.status}`);
          answers[at] = list;
        } catch (e) {
          unavailable.push({ wolf: w.name, presence: "online", error: `bad list answer: ${(e as Error).message}`.slice(0, 200) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FANOUT_CONCURRENCY, todo.length) }, worker));
    unavailable.sort((a, b) => a.wolf.localeCompare(b.wolf));
    const body = JSON.stringify({ items: answers.flat(), next: null }); // a v1 page; the wolves it could not ask ride in the header
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      ...(unavailable.length ? { "X-Wolfpack-Unavailable": encodeUnavailable(unavailable) } : {}),
    });
    res.end(body);
  }

  async function readWolves(
    paths: (wolf: string) => string[],
    opts: { deadlineMs?: number } = {},
  ): Promise<{ answers: Map<string, unknown[]>; unavailable: string[]; wolves: string[] }> {
    const wolves = (o.registry.list("wolves") as Array<{ name: string; host?: string; status?: string }>).filter((w) => w.status !== "retired");
    const unavailable: string[] = [];
    const answers = new Map<string, unknown[]>();
    const todo: Array<{ name: string; host: string }> = [];
    for (const w of wolves) {
      if (!w.host || o.link.presence(w.host) !== "online") unavailable.push(w.name);
      else todo.push({ name: w.name, host: w.host });
    }
    let next = 0;
    let over = false;
    const worker = async () => {
      while (next < todo.length && !over) {
        const w = todo[next++]!;
        // A wolf's reads run in parallel (cards and threads): one wolf costs one round trip, not two.
        const rs = await Promise.all(paths(w.name).map((path) => call(w.host, w.name, path)));
        try {
          const bodies = rs.map((r) => {
            if (!r.ok || r.status !== 200) throw new Error("no answer");
            return JSON.parse(r.body.toString("utf8")) as unknown;
          });
          if (!over) answers.set(w.name, bodies);
        } catch {
          if (!over) unavailable.push(w.name);
        }
      }
    };
    // Route-level deadline: whatever has not answered by then is unavailable (the caller serves it from its last good answer). Reads still in
    // flight finish or time out on their own timers and are dropped.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, opts.deadlineMs ?? 5_000);
      timer.unref();
    });
    await Promise.race([Promise.all(Array.from({ length: Math.min(FANOUT_CONCURRENCY, todo.length) }, worker)), deadline]);
    clearTimeout(timer);
    over = true;
    for (const w of todo) if (!answers.has(w.name) && !unavailable.includes(w.name)) unavailable.push(w.name);
    return { answers, unavailable, wolves: wolves.map((w) => w.name) };
  }

  return { listThreads, readWolves, onCollectFrame };
}

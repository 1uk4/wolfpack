/** Connections held by the locked helper, reached through this user's own socket to it. The wolf never gets a key. */
import net from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { ToolAskState } from "@wolfpack/protocol";
import {
  HELPER_NO_SUCH_ASK,
  HELPER_REQUEST_MAX_BYTES,
  HelperAskReplySchema,
  HelperCallReplySchema,
  HelperListReplySchema,
  HelperToolsReplySchema,
  type HelperListReply,
  type HelperRequest,
  type HelperToolsReply,
} from "@wolfpack/protocol/helper-socket";

const RUN_DIR = "/run/wolfpack-helper";
const REPLY_MAX_BYTES = 4 * 1024 * 1024;
const LIMITS = { listMs: 3_000, toolsMs: 30_000, callMs: 90_000, retryMs: [500, 1_500] };

/** A wolf gets these words and never the helper's own. */
const WHY: Record<string, string> = {
  off: "it is not switched on: switched off by the owner",
  blocked: "it is blocked for the whole pack",
  "not connected": "the service is not connected",
  "not supported yet": "connections held by the helper do not support this kind of service yet",
  // A direct call of a tool that has turned Ask first meanwhile.
  "needs approval": "it needs the owner's OK for every call now; call it again to ask the owner",
  "tool not available": "the service no longer lists it",
  "tool definition changed": "it changed since the owner allowed it, so it is off until the owner reviews it",
  "rules changed, try again": "the rules changed just now; try again",
  busy: "the helper is busy; try again later",
  "too busy": "the helper is busy; try again later",
  "helper is stopping": "the helper is stopping; try again later",
  "tool list too large": "the service's tool list is too large",
  "service call failed": "the service could not be reached",
  "wolves on this user changed": "the wolves on this computer changed, and the helper has to be set up again",
  // The helper says this for every request the owner no longer wants, not only for one the owner declined.
  "the owner declined this call": "the owner did not allow it, or it was cancelled",
  "too many calls are waiting for the owner": "too many calls are waiting for the owner",
  "the hub did not take the request, nothing was sent": "the hub did not take the request",
  "the call cannot be filed": "the call cannot be filed",
  "the hub cannot take the request right now, nothing was sent to the service; try again later":
    "the hub cannot take the request right now, nothing was sent to the service; try again later",
  "the hub did not confirm the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing":
    "the hub did not confirm the request. Nothing was sent to the service; the owner may still see the request, and approving it runs nothing",
  "the helper could not save the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing":
    "the helper could not save the request. Nothing was sent to the service; the owner may still see the request, and approving it runs nothing",
  "the arguments are over 16 KiB": "the arguments are over 16 KiB",
  "the arguments contain the service key": "the arguments contain the service key",
  "the arguments are nested too deeply": "the arguments are nested too deeply",
  "this tool needs no approval": "the tool needs no approval",
  "the asks cannot be used": "the helper cannot take requests that wait for the owner; tell the owner",
};
const why = (error: string) => (Object.hasOwn(WHY, error) ? WHY[error]! : "the helper refused it");
const BUSY = new Set(["busy", "too busy"]);
export const UNREACHABLE = "the helper that holds this service's key cannot be reached; tell the owner, and don't retry";
const BAD_ANSWER = "the helper's answer could not be read";
const STOPPED = "the turn was stopped";
/** Why nothing went out: a stopped turn and a full queue say nothing about the helper. */
const unsent = (answer: { full?: boolean }, signal: AbortSignal | undefined) => (signal?.aborted ? STOPPED : answer.full ? WHY.busy! : UNREACHABLE);

export type HelperService = Extract<HelperListReply, { ok: true }>["services"][number];
type HelperTool = Extract<HelperToolsReply, { ok: true }>["tools"][number];
/** `none`: nothing is at this user's socket. `refused`: something is, and it cannot be used now. */
export type HelperServices = { state: "ok"; services: HelperService[] } | { state: "none" | "refused" };

export type HelperOutcome =
  | { status: "done"; text: string; isError: boolean; truncated: boolean }
  /** It may or may not have gone out. Never sent again. */
  | { status: "unknown" }
  | { status: "refused"; why: string };

type HelperFiled =
  /** The state is not always `pending`: the same call made again gets the open request back. */
  | { status: "filed"; id: string; state: ToolAskState }
  /** It may or may not have been filed, and a filed one runs if the owner allows it. Never sent again. */
  | { status: "unknown" }
  | { status: "refused"; why: string };

export type HelperAsked =
  | { status: "state"; state: ToolAskState; result?: { text: string; truncated: boolean }; serviceError?: boolean }
  /** The helper holds no such ask: nothing more to poll for. */
  | { status: "gone" }
  /** `silent`: no reply at all, not even a refusal. */
  | { status: "later"; silent?: true };

export interface HelperAccess {
  list(signal?: AbortSignal): Promise<HelperServices>;
  /** The helper listed this id, or any without one, and has not answered since to say otherwise: no key of the wolf's own may serve it. */
  holds(service?: string): boolean;
  tools(service: string, tool: string | undefined, from: number, signal?: AbortSignal): Promise<{ tools: HelperTool[]; next?: number } | { why: string }>;
  call(service: string, tool: string, args: unknown, signal?: AbortSignal): Promise<HelperOutcome>;
  ask(service: string, tool: string, args: unknown, thread: string | undefined, signal?: AbortSignal): Promise<HelperFiled>;
  asked(id: string, signal?: AbortSignal): Promise<HelperAsked>;
}

/** Undefined for a user without a name, who can have no socket. */
export function helperSocketPath(): string | undefined {
  try {
    return join(RUN_DIR, userInfo().username, "helper.sock");
  } catch {
    return undefined;
  }
}

/** Sent without a reply: the request went out, or may have, and no readable reply came back. `absent`: nothing is at the socket. */
type Exchange = { sent: false; absent?: boolean; full?: true } | { sent: true; reply?: unknown };
const NOBODY = new Set(["ENOENT", "ENOTDIR", "ECONNREFUSED"]);

function exchange(path: string, line: string, timeoutMs: number, signal: AbortSignal | undefined): Promise<Exchange> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ sent: false });
    let sent = false;
    let absent = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const socket = net.connect(path);
    const end = (reply?: unknown) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      socket.destroy();
      resolve(sent ? { sent, reply } : { sent, absent });
    };
    const stop = () => end();
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop);
    socket.on("error", (e: NodeJS.ErrnoException) => {
      absent = !sent && NOBODY.has(e.code ?? "");
      stop();
    });
    socket.on("close", stop);
    socket.on("connect", () => {
      sent = true;
      socket.write(`${line}\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      const at = chunk.indexOf(10);
      size += chunk.length;
      if (size > REPLY_MAX_BYTES) return end();
      chunks.push(at < 0 ? chunk : chunk.subarray(0, at));
      if (at < 0) return;
      try {
        end(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        end();
      }
    });
  });
}

/** At most `most` at once: few connections, each read to its end at once. */
function turns(most: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  /** A place within `ms`, as its release; undefined when the time ran out or the turn was stopped. */
  return (ms: number, signal: AbortSignal | undefined): Promise<(() => void) | undefined> =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve(undefined);
      if (free > 0) {
        free--;
        return resolve(release);
      }
      const settle = (place?: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        resolve(place);
      };
      const granted = () => settle(release);
      const leave = () => {
        waiting.splice(waiting.indexOf(granted), 1);
        settle();
      };
      const timer = setTimeout(leave, ms);
      signal?.addEventListener("abort", leave);
      waiting.push(granted);
    });
}

const pause = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });

export function createHelperAccess(options: { socketPath: string | undefined; limits?: Partial<typeof LIMITS> }): HelperAccess {
  const limits = { ...LIMITS, ...options.limits };
  /** Every service call reads the list first, so it never waits behind a service that is slow to list its tools. */
  const lists = turns(2);
  const reads = turns(2);
  const calls = turns(4);
  let held = new Set<string>();

  /**
   * The wait for a place counts against the time limit. A request to file is not stopped by the turn once it is
   * being sent: the filed ask has to be recorded here.
   */
  async function send(request: HelperRequest, timeoutMs: number, signal: AbortSignal | undefined): Promise<Exchange> {
    if (options.socketPath === undefined) return { sent: false, absent: true };
    const started = Date.now();
    const queue = request.op === "call" || request.op === "ask" ? calls : request.op === "list" ? lists : reads;
    // Half the time for a call's place: one that gets it only as the calls ahead time out could have too little time left.
    const release = await queue(queue === calls ? timeoutMs / 2 : timeoutMs, signal);
    if (!release) return { sent: false, full: true };
    try {
      return await exchange(options.socketPath, JSON.stringify(request), timeoutMs - (Date.now() - started), request.op === "ask" ? undefined : signal);
    } finally {
      release();
    }
  }

  /** "busy" means not sent, so only that is tried again, a few times with a pause. */
  async function retried(request: HelperRequest, timeoutMs: number, signal: AbortSignal | undefined): Promise<Exchange> {
    for (let attempt = 0; ; attempt++) {
      const answer = await send(request, timeoutMs, signal);
      const refused = answer.sent ? HelperCallReplySchema.safeParse(answer.reply).data : undefined;
      const busy = refused?.ok === false && !("unsure" in refused) && BUSY.has(refused.error);
      const wait = limits.retryMs[attempt];
      if (!busy || wait === undefined) return answer;
      await pause(wait, signal);
      if (signal?.aborted) return answer;
    }
  }

  return {
    holds: (service) => (service === undefined ? held.size > 0 : held.has(service)),

    async list(signal) {
      const answer = await send({ op: "list" }, limits.listMs, signal);
      const reply = answer.sent ? HelperListReplySchema.safeParse(answer.reply).data : undefined;
      if (!answer.sent && answer.absent) return { state: "none" };
      if (!reply?.ok) return { state: "refused" };
      held = new Set(reply.services.map((s) => s.service));
      return { state: "ok", services: reply.services };
    },

    async tools(service, tool, from, signal) {
      const request: HelperRequest = { op: "tools", service, ...(tool === undefined ? {} : { tool }), ...(from ? { from } : {}) };
      const answer = await retried(request, limits.toolsMs, signal);
      if (!answer.sent) return { why: unsent(answer, signal) };
      const reply = HelperToolsReplySchema.safeParse(answer.reply).data;
      if (!reply) return { why: BAD_ANSWER };
      if (!reply.ok) return { why: why(reply.error) };
      return { tools: reply.tools, ...(reply.next === undefined ? {} : { next: reply.next }) };
    },

    async call(service, tool, args, signal) {
      const request: HelperRequest = { op: "call", service, tool, args };
      if (Buffer.byteLength(JSON.stringify(request)) > HELPER_REQUEST_MAX_BYTES) return { status: "refused", why: "the arguments are too large" };
      const answer = await retried(request, limits.callMs, signal);
      if (!answer.sent) return { status: "refused", why: unsent(answer, signal) };
      const reply = HelperCallReplySchema.safeParse(answer.reply).data;
      if (!reply) return { status: "unknown" };
      if (reply.ok) return { status: "done", ...reply.result };
      // "internal" is also what the socket says when the helper fails at any point of a call, so it may have run.
      if ("unsure" in reply || reply.error === "internal") return { status: "unknown" };
      return { status: "refused", why: why(reply.error) };
    },

    async ask(service, tool, args, thread, signal) {
      const request: HelperRequest = { op: "ask", service, tool, args, ...(thread === undefined ? {} : { thread }) };
      if (Buffer.byteLength(JSON.stringify(request)) > HELPER_REQUEST_MAX_BYTES) return { status: "refused", why: "the arguments are too large" };
      const answer = await retried(request, limits.callMs, signal);
      if (!answer.sent) return { status: "refused", why: unsent(answer, signal) };
      const reply = HelperAskReplySchema.safeParse(answer.reply).data;
      if (!reply) return { status: "unknown" };
      if (reply.ok) return { status: "filed", id: reply.id, state: reply.state };
      return reply.error === "internal" ? { status: "unknown" } : { status: "refused", why: why(reply.error) };
    },

    async asked(id, signal) {
      const answer = await send({ op: "asked", id }, limits.toolsMs, signal);
      if (!answer.sent || answer.reply === undefined) return { status: "later", silent: true };
      const reply = HelperAskReplySchema.safeParse(answer.reply).data;
      if (reply?.ok === false && reply.error === HELPER_NO_SUCH_ASK) return { status: "gone" };
      if (!reply?.ok || reply.id !== id) return { status: "later" };
      const { state, result, serviceError } = reply;
      return {
        status: "state",
        state,
        ...(result ? { result: { text: result.text, truncated: result.truncated } } : {}),
        ...(serviceError === undefined ? {} : { serviceError }),
      };
    },
  };
}

import { randomUUID } from "node:crypto";
import { definitionHash, type ApprovalPort, type ApprovalRequest, type CallOutcome } from "@wolfpack/gateway";
import {
  canonicalArgsJson,
  TOOL_ASK_ARGS_MAX_BYTES,
  ToolAskActionSchema,
  toolAskDigestInput,
  type ClaimToolAskBody,
  type ConnectionKind,
  type FileToolAskBody,
  type ListToolAsksResponse,
  type ToolAsk,
  type ToolAskAction,
  type ToolAskResponse,
  type ToolAskResultBody,
} from "@wolfpack/protocol";
import { outside } from "./output.js";
import { createToolAskLedger, isSettled, type LedgerEntry } from "./tool-ask-ledger.js";

export interface ToolAsksHub {
  file(body: FileToolAskBody): Promise<ToolAskResponse>;
  list(): Promise<ListToolAsksResponse>;
  claim(id: string, body: ClaimToolAskBody): Promise<ToolAskResponse>;
  report(id: string, body: ToolAskResultBody): Promise<unknown>;
}

/** Undefined: credential not current. The host aborts `fn` and awaits it before acknowledging a disconnect or new key. */
export type WithConnection = <T>(connectionId: string, credentialGeneration: string, fn: (signal: AbortSignal) => Promise<T>) => Promise<T | undefined>;

interface ToolAskThreads {
  said(thread: string | undefined, start: string, end: string): boolean;
  tell(thread: string | undefined, text: string): Promise<unknown>;
}

export interface ToolAsksOptions {
  den: string;
  wolf: string;
  hub: ToolAsksHub;
  withConnection: WithConnection;
  toolHash(connectionId: string, tool: string, signal: AbortSignal): Promise<string | undefined>;
  /** A `RunApproved` that must send nothing once the signal is aborted. */
  run(request: ApprovalRequest, signal: AbortSignal): Promise<CallOutcome>;
  threads: ToolAskThreads;
  log: (line: string) => void;
}

export interface ToolAskContext {
  service: ConnectionKind;
  origin: string;
  definitionHash: string;
  credentialGeneration: string;
  key: string;
  thread?: string | undefined;
}

export interface ToolAskPort extends ApprovalPort {
  file(request: ApprovalRequest): Promise<{ id: string; message: string }>;
}

class ToolAskRefused extends Error {
  override name = "ToolAskRefused";
}

type Outcome = NonNullable<LedgerEntry["outcome"]>;

const MAX_DEPTH = 64;
const SAID = "Service call ";
const markerOf = (id: string) => `[tool-ask:${id}]`;
const UNSENT = new Set(["declined", "expired", "void"]);
const STOPPED = "the service was disconnected or its key changed";
const statusOf = (e: unknown): number | undefined => {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
};
const isFinal = (status: number | undefined) => status !== undefined && status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
const nameOf = (e: unknown) => (e instanceof Error ? e.name : "error");

function checkJson(value: unknown, key: string, depth: number): void {
  if (depth > MAX_DEPTH) throw new ToolAskRefused("the arguments are nested too deeply");
  const noKey = (text: string) => {
    if (key && text.includes(key)) throw new ToolAskRefused("the arguments contain the service key");
  };
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") return noKey(value);
  if (typeof value === "number" && Number.isFinite(value)) return noKey(String(value));
  if (Array.isArray(value)) return value.forEach((v) => checkJson(v, key, depth + 1));
  const proto = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (proto !== Object.prototype && proto !== null) throw new ToolAskRefused("the arguments hold a value JSON cannot carry");
  for (const [name, v] of Object.entries(value as object)) {
    noKey(name);
    if (v !== undefined) checkJson(v, key, depth + 1);
  }
}

function actionOf(wolf: string, request: ApprovalRequest, context: ToolAskContext): ToolAskAction {
  const { args, summary, precondition } = request;
  if (typeof args !== "object" || args === null || Array.isArray(args)) throw new ToolAskRefused("the arguments are not a JSON object");
  checkJson(args, context.key, 0);
  checkJson([summary, precondition ?? null], context.key, 0);
  const argsJson = canonicalArgsJson(args);
  if (Buffer.byteLength(argsJson) > TOOL_ASK_ARGS_MAX_BYTES) throw new ToolAskRefused("the arguments are over 16 KiB");
  const parsed = ToolAskActionSchema.safeParse({
    wolf,
    connectionId: request.connectionId,
    service: context.service,
    origin: context.origin,
    tool: request.tool,
    definitionHash: context.definitionHash,
    credentialGeneration: context.credentialGeneration,
    argsJson,
    summary,
    ...(precondition ? { precondition } : {}),
    emailGuests: request.emailGuests,
  });
  if (!parsed.success) throw new ToolAskRefused(`this call cannot be filed: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")} is not usable`);
  return parsed.data;
}

const digestOf = (action: ToolAskAction) => definitionHash(toolAskDigestInput(action));

function outcomeOf(o: CallOutcome): { outcome: Outcome; result?: LedgerEntry["result"] } {
  switch (o.status) {
    case "done":
      return { outcome: { state: "done", serviceError: o.isError }, result: { text: o.text, truncated: o.truncated } };
    case "not_sent": {
      const why = o.refusal ? `the tool is ${o.refusal}` : `it could not be sent (${o.error.kind})`;
      return { outcome: { state: "not_sent", reason: why } };
    }
    default:
      return { outcome: { state: "unknown", reason: `no usable answer came back (${o.error.kind})` } };
  }
}

function toldText(e: LedgerEntry): string {
  const { state, reason, serviceError } = e.outcome!;
  const head = `${SAID}${JSON.stringify(e.tool)} of ${e.connectionId}`;
  const why = reason ? ` Reason: ${reason}` : "";
  const body = () => {
    if (!e.result) return "\nIts result is not available.";
    const shown = outside(e.result.text);
    return `${e.result.truncated || shown.cut ? "\nThe result is cut." : ""}\n${shown.text}`;
  };
  const said = {
    done: () => `${head} ran after the owner allowed it${serviceError ? ", and the service answered with an error" : ""}.${body()}`,
    declined: () => `${head} was not run: the owner declined it.${why}`,
    expired: () => `${head} was not run: it expired.`,
    void: () => `${head} was not run: the request was withdrawn.${why}`,
    not_sent: () => `${head} was not sent.${why}`,
    unknown: () => `${head}: UNKNOWN whether it ran. Check the service before doing anything else.${why}`,
  }[state as "done" | "declined" | "expired" | "void" | "not_sent" | "unknown"]();
  return `${said}\n${markerOf(e.id)}`;
}

export function createToolAsks(o: ToolAsksOptions) {
  const ledger = createToolAskLedger(o.den);
  const telling = new Set<string>();
  let running: Promise<void> | undefined;
  const log = (line: string) => o.log(`tool asks: ${line}`);

  function finish(id: string, outcome: Outcome, extra: { report?: boolean; result?: LedgerEntry["result"] } = {}): void {
    ledger.update(id, { phase: "finished", outcome, ...(extra.result ? { result: extra.result } : {}), ...(extra.report ? { report: true } : {}) });
    log(`${id} ${outcome.state}`);
  }
  const notSent = (id: string, reason: string) => finish(id, { state: "not_sent", reason }, { report: true });

  function ended(e: LedgerEntry, ask: ToolAsk | undefined): void {
    if (!ask) {
      // The list drops old finished asks, so how it ended is not known; a claimed one is still owed a report.
      return finish(e.id, { state: "not_sent", reason: "it is no longer open on the hub" }, { report: e.phase === "claiming" });
    }
    if (e.phase === "claiming" && !UNSENT.has(ask.state)) return notSent(e.id, "the hub no longer let it run");
    finish(e.id, {
      state: ask.state,
      ...(ask.reason ? { reason: ask.reason } : {}),
      ...(ask.serviceError === undefined ? {} : { serviceError: ask.serviceError }),
    });
  }

  async function send(entry: LedgerEntry, action: ToolAskAction): Promise<void> {
    const { id } = entry;
    let sending = false;
    let done: ReturnType<typeof outcomeOf> | undefined;
    try {
      done = await o.withConnection(action.connectionId, action.credentialGeneration, async (signal) => {
        const unsent = (reason: string) => ({ outcome: { state: "not_sent" as const, reason } });
        let hash: string | undefined;
        try {
          hash = await o.toolHash(action.connectionId, action.tool, signal);
        } catch {
          return unsent(signal.aborted ? STOPPED : "the service's tool list could not be read");
        }
        if (signal.aborted) return unsent(STOPPED);
        if (hash !== action.definitionHash) return unsent("the tool's definition changed");
        const request: ApprovalRequest = {
          connectionId: action.connectionId,
          tool: action.tool,
          args: JSON.parse(action.argsJson),
          summary: action.summary,
          ...(action.precondition ? { precondition: action.precondition } : {}),
          emailGuests: action.emailGuests,
        };
        // No await between this write and the call: an abort cannot slip in between.
        ledger.update(id, { phase: "sending" });
        sending = true;
        return outcomeOf(await o.run(request, signal));
      });
    } catch (e) {
      log(`${id} failed (${nameOf(e)})`);
      done = {
        outcome: sending ? { state: "unknown", reason: "the call failed without an answer" } : { state: "not_sent", reason: "the wolf could not start it" },
      };
    }
    done ??= { outcome: { state: "not_sent", reason: STOPPED } };
    finish(id, done.outcome, { report: true, result: done.result });
  }

  async function claim(entry: LedgerEntry): Promise<void> {
    const { id, digest } = entry;
    const attempt = entry.attempt ?? randomUUID();
    const claiming = ledger.update(id, { phase: "claiming", attempt });
    let ask: ToolAsk;
    try {
      ({ ask } = await o.hub.claim(id, { attempt, digest }));
    } catch (e) {
      const status = statusOf(e);
      // Anything else may be a lost answer: the same attempt claims again.
      if (status !== 409 && status !== 404) throw e;
      const now = (await o.hub.list()).asks.find((a) => a.id === id);
      // Not yet: the hub refuses while the connection is not connected, and the ask stays claimable until it expires.
      if (now?.state === "approved") return;
      if (now && UNSENT.has(now.state)) return ended(claiming, now);
      return notSent(id, "the hub refused the claim");
    }
    if (ask.id !== id || ask.state !== "sending" || ask.attempt !== attempt || digestOf(ask.action) !== digest || ask.action.wolf !== o.wolf)
      return notSent(id, "the hub's approved request is not the one that was filed");
    await send(claiming, ask.action);
  }

  async function advance(entry: LedgerEntry, ask: ToolAsk | undefined): Promise<void> {
    const open = entry.phase === "claiming" ? ["approved", "sending"] : ["approved"];
    if (ask && open.includes(ask.state)) return claim(entry);
    if (ask && entry.phase === "filed" && (ask.state === "pending" || ask.state === "sending")) return;
    ended(entry, ask);
  }

  async function report(e: LedgerEntry): Promise<void> {
    const { state, reason, serviceError } = e.outcome!;
    const attempt = e.attempt!;
    try {
      await o.hub.report(
        e.id,
        state === "done"
          ? { state, attempt, serviceError: serviceError === true }
          : { state: state as "not_sent" | "unknown", attempt, ...(reason ? { reason } : {}) },
      );
    } catch (error) {
      if (!isFinal(statusOf(error))) return log(`${e.id} result not reported yet (${nameOf(error)})`);
    }
    ledger.update(e.id, { report: false });
  }

  function tell(e: LedgerEntry): void {
    if (telling.has(e.id)) return;
    const told = () => void ledger.update(e.id, { told: true, result: undefined });
    if (o.threads.said(e.thread, SAID, markerOf(e.id))) return told();
    telling.add(e.id);
    o.threads
      .tell(e.thread, toldText(e))
      .then(told)
      .catch((error) => log(`${e.id} not told yet (${nameOf(error)})`))
      .finally(() => telling.delete(e.id));
  }

  const each = async (entries: LedgerEntry[], work: (e: LedgerEntry) => unknown) => {
    await Promise.all(
      entries.map(async (e) => {
        try {
          await work(e);
        } catch (error) {
          log(`${e.id} waits (${nameOf(error)})`);
        }
      }),
    );
  };

  async function pass(): Promise<void> {
    // Read before the hub's list, so a call filed meanwhile is not taken for one the hub dropped.
    const entries = ledger.read().filter((e) => !isSettled(e));
    // Passes never overlap, so a `sending` found here was left by a process that stopped.
    for (const e of entries.filter((x) => x.phase === "sending"))
      finish(e.id, { state: "unknown", reason: "the wolf stopped while the call was being sent" }, { report: true });
    const open = entries.filter((e) => e.phase === "filed" || e.phase === "claiming");
    let unlisted: { error: unknown } | undefined;
    if (open.length) {
      try {
        const asks = new Map((await o.hub.list()).asks.map((a) => [a.id, a]));
        await each(open, (e) => advance(e, asks.get(e.id)));
      } catch (error) {
        unlisted = { error };
      }
    }
    const finished = () => ledger.read().filter((e) => e.phase === "finished" && !isSettled(e));
    await each(
      finished().filter((e) => e.report),
      report,
    );
    await each(
      finished().filter((e) => !e.told),
      tell,
    );
    if (unlisted) throw unlisted.error;
  }

  async function file(request: ApprovalRequest, context: ToolAskContext): Promise<{ id: string; message: string }> {
    const action = actionOf(o.wolf, request, context);
    const digest = digestOf(action);
    ledger.read(); // an unusable ledger refuses before the owner is asked
    let ask: ToolAsk;
    try {
      ({ ask } = await o.hub.file({ action, digest, ...(context.thread ? { thread: context.thread } : {}) }));
    } catch (e) {
      if (statusOf(e) !== undefined) throw e;
      throw new ToolAskRefused("Not run: the hub could not be reached. Making the same call again is safe.");
    }
    if (ask.digest !== digest || digestOf(ask.action) !== digest) throw new ToolAskRefused("Not run: the hub answered with a different request.");
    const known = ledger.get(ask.id);
    if (known?.phase === "finished") throw new ToolAskRefused(`Not run again: ${ask.id} has already ended. Its result arrives in the thread that asked.`);
    if (!known) {
      ledger.add({
        id: ask.id,
        digest,
        connectionId: action.connectionId,
        tool: action.tool,
        phase: "filed",
        ...(context.thread ? { thread: context.thread } : {}),
      });
    }
    log(`${ask.id} filed`);
    return {
      id: ask.id,
      message: `Not run. Waiting for the owner (${ask.id}, expires ${ask.expiresAt}). Carry on; don't call again; the result will arrive here.`,
    };
  }

  return {
    port: (context: ToolAskContext): ToolAskPort => ({ file: (request) => file(request, context) }),
    sync(): Promise<void> {
      running ??= pass().finally(() => (running = undefined));
      return running;
    },
  };
}

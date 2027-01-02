import { randomUUID } from "node:crypto";
import { definitionHash, type ApprovalPort, type ApprovalRequest, type CallOutcome, type RunApproved } from "@wolfpack/gateway";
import {
  canonicalArgsJson,
  type ClaimToolAskBody,
  TOOL_ASK_ARGS_MAX_BYTES,
  TOOL_ASK_REASON_MAX,
  ToolAskActionSchema,
  toolAskDigestInput,
  type ConnectionKind,
  type ToolAsk,
  type ToolAskAction,
} from "@wolfpack/protocol";
import type { ToolAsksHub } from "./ports.js";
import { outside } from "./output.js";
import { isSettled, type FilingIntent, type LedgerEntry, type ToolAskLedger } from "./tool-ask-ledger.js";

export type { ToolAsksHub };

/** Undefined, `fn` not run: not the current credential. Ending one: stop admitting it synchronously, abort, await every `fn`, then acknowledge. */
export type WithConnection = <T>(
  connectionId: string,
  credentialGeneration: string,
  fn: (signal: AbortSignal) => Promise<T>,
  askId?: string,
) => Promise<T | undefined>;

interface ToolAskThreads {
  said(thread: string | undefined, start: string, end: string): boolean;
  tell(thread: string | undefined, text: string): Promise<unknown>;
}

export interface ToolAsksOptions {
  ledger: ToolAskLedger;
  wolf: string;
  hub: Pick<ToolAsksHub, "file" | "list" | "report">;
  /** Answers only an approval that holds, as `sending`, else 409 or 404. The host lets one work once (again only for the same attempt) and checks expiry and digest. */
  authorize(id: string, claim: ClaimToolAskBody): Promise<ToolAsk>;
  withConnection: WithConnection;
  /** Lists the service's tools now, never from a cache, and gives up when the signal aborts. */
  toolHash(connectionId: string, tool: string, signal: AbortSignal): Promise<string | undefined>;
  runFor(definitionHash: string): RunApproved;
  /** False while nothing may be claimed: an approval claimed then is used up without running. */
  ready: () => boolean;
  threads?: ToolAskThreads;
  settled?: (entry: LedgerEntry) => Promise<void>;
  log: (line: string) => void;
  now?: () => number;
  sendTimeoutMs?: number;
  graceMs?: number;
}

export interface ToolAskContext {
  service: ConnectionKind;
  origin: string;
  definitionHash: string;
  credentialGeneration: string;
  key: string | string[];
  thread?: string | undefined;
}

export interface ToolAskPort extends ApprovalPort {
  file(request: ApprovalRequest): Promise<{ id: string; message: string }>;
}

export class ToolAskRefused extends Error {
  override name = "ToolAskRefused";
}

type Outcome = NonNullable<LedgerEntry["outcome"]>;

const MAX_DEPTH = 64;
const SAID = "Service call ";
const markerOf = (id: string) => `[tool-ask:${id}]`;
const WARNING = "The call may or may not have gone out. Check the service before doing anything else.";
const UNSENT = new Set(["declined", "expired", "void"]);
const BACKOFF_FIRST_MS = 5_000;
const CLAIM_BACKOFF_MAX_MS = 60_000;
const REPORT_BACKOFF_MAX_MS = 5 * 60_000;
const ANSWERED_KEPT_MS = 10 * 60_000;
const STOPPED = "the service was disconnected or its key changed";
const statusOf = (e: unknown): number | undefined => {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
};
const isFinal = (status: number | undefined) => status !== undefined && status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
const isAbsent = (e: unknown) => {
  const status = statusOf(e);
  return status === 404 || status === 501;
};
const nameOf = (e: unknown) => (e instanceof Error ? e.name : "error");

function checkJson(value: unknown, key: string | string[], depth: number): void {
  if (depth > MAX_DEPTH) throw new ToolAskRefused("the arguments are nested too deeply");
  const noKey = (text: string) => {
    if ([key].flat().some((k) => k && text.includes(k))) throw new ToolAskRefused("the arguments contain the service key");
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

type Ended = { outcome: Outcome; result?: LedgerEntry["result"] };
const unsent = (reason: string): Ended => ({ outcome: { state: "not_sent", reason } });
const unknown = (reason: string): Ended => ({ outcome: { state: "unknown", reason } });

function outcomeOf(o: CallOutcome): Ended {
  switch (o.status) {
    case "done":
      return { outcome: { state: "done", serviceError: o.isError }, result: { text: o.text, truncated: o.truncated } };
    case "not_sent":
      if (o.refusal) return unsent(`the tool is ${o.refusal}`);
      // A refusal's message is our own text and says what changed; other errors can carry the service's. Console parser: thread-message.ts.
      if (o.error.kind === "wrong_key") return unsent(`it was not done: ${o.error.message}`);
      return unsent(o.error.kind === "refused" ? `it was refused: ${o.error.message}` : `it could not be sent (${o.error.kind})`);
    default:
      return unknown(`no usable answer came back (${o.error.kind})`);
  }
}

const nameIn = (e: { tool: string; connectionId: string }) => `${SAID}${JSON.stringify(e.tool)} of ${e.connectionId}`;

function toldText(e: LedgerEntry): string {
  const { state, reason, serviceError } = e.outcome!;
  const head = nameIn(e);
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
    unknown: () => `${head}: UNKNOWN whether it ran. ${WARNING}${why}`,
  }[state as "done" | "declined" | "expired" | "void" | "not_sent" | "unknown"]();
  return `${said}\n${markerOf(e.id)}`;
}

export function createToolAsks(o: ToolAsksOptions) {
  const { now = Date.now, sendTimeoutMs = 120_000, graceMs = 5_000, ready } = o;
  const { ledger } = o;
  const attempts = new Set<string>();
  const inflight = new Set<string>();
  const telling = new Set<string>();
  const filing: string[] = [];
  const jobs = new Set<Promise<void>>();
  const later = new Map<string, { at: number; delay: number }>();
  let running: Promise<void> | undefined;
  let silenced = false;
  const log = (line: string) => o.log(`tool asks: ${line}`);

  const due = (key: string) => now() >= (later.get(key)?.at ?? 0);
  function putOff(key: string, max: number): void {
    const delay = Math.min((later.get(key)?.delay ?? BACKOFF_FIRST_MS / 2) * 2, max);
    later.set(key, { delay, at: now() + delay });
  }

  function background(label: string, work: () => Promise<unknown>, after: () => void): void {
    const job: Promise<void> = work()
      .then(
        () => {},
        (error) => log(`${label} (${nameOf(error)})`),
      )
      .finally(() => {
        after();
        jobs.delete(job);
      });
    jobs.add(job);
  }

  function finish(id: string, outcome: Outcome, extra: { report?: boolean; result?: LedgerEntry["result"] } = {}): void {
    ledger.update(id, { phase: "finished", outcome, ...(extra.result ? { result: extra.result } : {}), ...(extra.report ? { report: true } : {}) });
    log(`${id} ${outcome.state}`);
  }
  const notSent = (id: string, reason: string) => finish(id, unsent(reason).outcome, { report: true });

  function ended(e: LedgerEntry, ask: ToolAsk | undefined): void {
    const claimed = e.phase === "claiming";
    const perhaps = (why: string) => finish(e.id, unknown(why).outcome, { report: claimed });
    if (!ask) return perhaps("it is no longer listed on the hub");
    // A host with `settled` is the only sender, and the ledger says `sending` before anything goes out.
    if (ask.state === "sending") return claimed && o.settled ? notSent(e.id, "it stopped before it was sent") : perhaps("another attempt has this call");
    if (ask.state === "done") return perhaps("another attempt ran it, and its result is not here");
    if (ask.state === "unknown") return perhaps("the hub has no result for it");
    if (claimed && !UNSENT.has(ask.state)) return notSent(e.id, "the hub no longer let it run");
    finish(e.id, { state: ask.state, ...(ask.reason ? { reason: ask.reason } : {}) });
  }

  const hostReason = () => (ready() ? STOPPED : "the wolf was stopping");

  async function send(entry: LedgerEntry, action: ToolAskAction): Promise<void> {
    const { id } = entry;
    let sending = false;
    let ran: Ended | undefined;
    const deadline = new AbortController();
    let giveUp!: (value: Ended) => void;
    const gaveUp = new Promise<Ended>((resolve) => (giveUp = resolve));
    let timer = setTimeout(() => {
      deadline.abort();
      timer = setTimeout(() => sending && giveUp(unknown("it did not answer in time and could not be stopped")), graceMs);
    }, sendTimeoutMs);

    const work = async (host: AbortSignal): Promise<Ended> => {
      const signal = AbortSignal.any([host, deadline.signal]);
      const stopped = () => unsent(deadline.signal.aborted ? "it took too long to start" : hostReason());
      let hash: string | undefined;
      try {
        hash = await o.toolHash(action.connectionId, action.tool, signal);
      } catch {
        return signal.aborted ? stopped() : unsent("the service's tool list could not be read");
      }
      if (signal.aborted) return stopped();
      if (hash !== action.definitionHash) return unsent("the tool's definition changed");
      const request: ApprovalRequest = {
        connectionId: action.connectionId,
        tool: action.tool,
        args: JSON.parse(action.argsJson),
        summary: action.summary,
        ...(action.precondition ? { precondition: action.precondition } : {}),
        emailGuests: action.emailGuests,
      };
      // No await before `run`, which has to check the signal itself: an abort can still come before the write goes out.
      ledger.update(id, { phase: "sending" });
      sending = true;
      ran = outcomeOf(await o.runFor(action.definitionHash)(request, signal));
      if (deadline.signal.aborted) log(`${id} answered after the deadline`);
      return ran;
    };
    const call = o.withConnection(action.connectionId, action.credentialGeneration, work, id).then(
      (value) => ran ?? (sending ? unknown("the call ended without an answer") : (value ?? unsent(hostReason()))),
      (error) => {
        log(`${id} failed (${nameOf(error)})`);
        return ran ?? (sending ? unknown("the call failed without an answer") : unsent("the wolf could not start it"));
      },
    );
    try {
      const done = await Promise.race([call, gaveUp]);
      finish(id, done.outcome, { report: true, result: done.result });
    } finally {
      clearTimeout(timer);
    }
  }

  async function claim(entry: LedgerEntry): Promise<void> {
    const { id, digest } = entry;
    const again = entry.phase === "claiming" && attempts.has(entry.attempt!);
    const attempt = again ? entry.attempt! : randomUUID();
    attempts.add(attempt);
    const claiming = again ? entry : ledger.update(id, { phase: "claiming", attempt });
    let ask: ToolAsk;
    try {
      ask = await o.authorize(id, { attempt, digest });
    } catch (e) {
      const status = statusOf(e);
      // Anything else may be a lost answer: the same attempt claims again.
      if (status !== 409 && status !== 404) throw e;
      const shown = (await o.hub.list()).asks.find((a) => a.id === id);
      // Not yet: the hub refuses while the connection is not connected, and the ask stays claimable until it expires.
      if (shown?.state === "approved") return putOff(`claim:${id}`, CLAIM_BACKOFF_MAX_MS);
      if (shown?.state === "sending" && shown.attempt === attempt) return notSent(id, "the hub refused the claim");
      return ended(claiming, shown);
    }
    if (ask.state === "sending" && ask.attempt !== attempt) return ended(claiming, ask);
    if (ask.id !== id || ask.state !== "sending" || ask.digest !== digest || digestOf(ask.action) !== digest || ask.action.wolf !== o.wolf)
      return notSent(id, "the hub's approved request is not the one that was filed");
    await send(claiming, ask.action);
  }

  function advance(entry: LedgerEntry, ask: ToolAsk | undefined): void {
    const repeat = entry.phase === "claiming" && attempts.has(entry.attempt!) && ask?.state === "sending" && ask.attempt === entry.attempt;
    if (ask?.state === "approved" || repeat) {
      if (!ready() || !due(`claim:${entry.id}`)) return;
      inflight.add(entry.id);
      return background(
        `${entry.id} waits`,
        async () => {
          await claim(entry);
          await deliver(entry.id);
        },
        () => inflight.delete(entry.id),
      );
    }
    if (ask?.state === "pending" && entry.phase === "filed") return;
    ended(entry, ask);
  }

  async function report(e: LedgerEntry): Promise<void> {
    if (!due(`report:${e.id}`)) return;
    const { state, reason = "", serviceError } = e.outcome!;
    const attempt = e.attempt!;
    const why = (state === "unknown" ? `${reason}. ${WARNING}` : reason).slice(0, TOOL_ASK_REASON_MAX);
    try {
      await o.hub.report(
        e.id,
        state === "done"
          ? { state, attempt, serviceError: serviceError === true }
          : { state: state as "not_sent" | "unknown", attempt, ...(why ? { reason: why } : {}) },
      );
    } catch (error) {
      const status = statusOf(error);
      if (!isFinal(status)) {
        if (status === 401 || status === 403 || status === 429) putOff(`report:${e.id}`, REPORT_BACKOFF_MAX_MS);
        return log(`${e.id} result not reported yet (${nameOf(error)})`);
      }
    }
    ledger.update(e.id, { report: false });
  }

  function say(id: string, threads: () => (string | undefined)[], text: string, told: () => void): void {
    if (telling.has(id)) return;
    telling.add(id);
    background(
      `${id} not told yet`,
      async () => {
        const done = new Set<string | undefined>();
        for (let due = threads(); due.length; due = threads().filter((t) => !done.has(t))) {
          for (const thread of due) {
            if (!o.threads!.said(thread, SAID, markerOf(id))) await o.threads!.tell(thread, text);
            done.add(thread);
          }
        }
        told();
      },
      () => telling.delete(id),
    );
  }

  function settle(id: string, take: () => Promise<void>): void {
    if (telling.has(id)) return;
    telling.add(id);
    background(
      `${id} not taken yet`,
      async () => {
        await take();
        ledger.update(id, { told: true, result: undefined });
      },
      () => telling.delete(id),
    );
  }

  const askersOf = (e: LedgerEntry) => [e.thread, ...(e.also ?? []).map((t) => t || undefined)];
  const tell = (e: LedgerEntry) =>
    o.settled
      ? settle(e.id, () => o.settled!(ledger.get(e.id) ?? e))
      : say(
          e.id,
          () => askersOf(ledger.get(e.id) ?? e),
          toldText(e),
          () => ledger.update(e.id, { told: true, result: undefined }),
        );

  async function deliver(id: string): Promise<void> {
    const e = ledger.get(id);
    if (e?.phase !== "finished") return;
    if (e.report) await report(e);
    if (!e.told) tell(e);
  }

  const entryOf = (ask: ToolAsk, { digest, connectionId, tool }: FilingIntent | LedgerEntry, thread: string | undefined): LedgerEntry => ({
    id: ask.id,
    digest,
    connectionId,
    tool,
    phase: "filed",
    ...(thread ? { thread } : {}),
  });

  const forget = (i: FilingIntent) => ledger.forget(i.digest, i.thread);

  function alsoTell(known: LedgerEntry, thread: string | undefined): void {
    // A host with `settled` tells no thread, so the names would only grow the ledger.
    if (o.settled) return;
    const also = thread ?? "";
    if (also === (known.thread ?? "") || known.also?.includes(also)) return;
    ledger.update(known.id, { also: [...(known.also ?? []), also], ...(known.told ? { told: false } : {}) });
  }

  /** False once a later filing of the same call is in flight or recorded: that one is not this one to forget. */
  const stillOpen = ({ digest, thread, at }: FilingIntent) =>
    !filing.includes(digest) && ledger.intents().some((i) => i.digest === digest && i.thread === thread && i.at === at);

  function adopt(intent: FilingIntent, asks: ToolAsk[]): void {
    if (!stillOpen(intent)) return;
    const known = new Map(ledger.read().map((e) => [e.id, e]));
    const same = asks.filter((a) => a.digest === intent.digest && digestOf(a.action) === intent.digest && a.action.wolf === o.wolf);
    const open = (a: ToolAsk) => ["pending", "approved", "sending"].includes(a.state);
    const rank = (a: ToolAsk) => (open(a) ? "1" : "0") + a.filedAt;
    const held = same.find((a) => open(a) && known.has(a.id));
    if (held) {
      alsoTell(known.get(held.id)!, intent.thread);
      return forget(intent);
    }
    const [found] = same.filter((a) => !known.has(a.id)).sort((a, b) => rank(b).localeCompare(rank(a)));
    if (found) {
      log(`${found.id} taken up`);
      return ledger.add(entryOf(found, intent, intent.thread));
    }
    if (intent.answered) {
      if (now() - intent.at >= ANSWERED_KEPT_MS) forget(intent);
      return;
    }
    if (o.settled) return forget(intent);
    const id = `filing-${intent.digest.slice(0, 16)}-${intent.at}`;
    const text = `${nameIn(intent)} may not have reached the owner: the hub lists no request for it, so it will not run from here. Check the service before doing anything else, then make the call again if it is still wanted.\n${markerOf(id)}`;
    say(
      id,
      () => [intent.thread],
      text,
      () => stillOpen(intent) && forget(intent),
    );
  }

  const attempted = (id: string, work: () => unknown) => {
    try {
      work();
    } catch (error) {
      log(`${id} waits (${nameOf(error)})`);
    }
  };

  async function pass(): Promise<void> {
    // Read before the hub's list, so a call filed meanwhile is not taken for one the hub dropped.
    const before = ledger.read().filter((e) => !isSettled(e));
    const intents = ledger.intents().filter((i) => !filing.includes(i.digest));
    for (const e of before.filter((x) => x.phase === "sending" && !inflight.has(x.id)))
      finish(e.id, unknown("the wolf stopped while the call was being sent").outcome, { report: true });
    const open = before.filter((e) => e.phase === "filed" || e.phase === "claiming");
    let unlisted: { error: unknown } | undefined;
    if (open.length || intents.length) {
      try {
        const { asks } = await o.hub.list();
        silenced = false;
        const byId = new Map(asks.map((a) => [a.id, a]));
        for (const { id } of open) {
          const e = ledger.get(id);
          if ((e?.phase === "filed" || e?.phase === "claiming") && !inflight.has(id)) attempted(id, () => advance(e, byId.get(id)));
        }
        for (const intent of intents) attempted("a filing", () => adopt(intent, asks));
      } catch (error) {
        // An older hub has no such route: nothing to hear from it, and nothing to say about that every few seconds.
        if (!isAbsent(error)) unlisted = { error };
        else if (open.length && !silenced) {
          log(`this hub does not list requests; ${open.length} still waiting here`);
          silenced = true;
        }
      }
    }
    for (const { id } of ledger.read().filter((e) => e.phase === "finished" && !isSettled(e) && !inflight.has(e.id))) {
      await deliver(id).catch((error) => log(`${id} waits (${nameOf(error)})`));
    }
    if (unlisted) throw unlisted.error;
  }

  function filedMessage(ask: ToolAsk, known: LedgerEntry | undefined): string {
    const rest = "Carry on; don't call again; the result will arrive here.";
    if (ask.state === "sending" || known?.phase === "sending") return `Allowed by the owner and being run (${ask.id}). ${rest}`;
    if (ask.state === "approved") return `Not run yet. The owner allowed it and it is about to run (${ask.id}). ${rest}`;
    return `Not run. Waiting for the owner (${ask.id}, expires ${ask.expiresAt}). ${rest}`;
  }

  function record(ask: ToolAsk, action: ToolAskAction, thread: string | undefined): LedgerEntry | undefined {
    const known = ledger.get(ask.id);
    if (known?.phase === "finished") {
      ledger.forget(known.digest, thread);
      const perhaps = known.outcome?.state === "unknown" ? ` UNKNOWN whether it ran. ${WARNING}` : "";
      throw new ToolAskRefused(`Not run again: ${ask.id} has already ended.${perhaps} Its result arrives in the thread that asked.`);
    }
    ledger.add(entryOf(ask, { id: ask.id, digest: ask.digest, connectionId: action.connectionId, tool: action.tool, phase: "filed" }, thread));
    if (known) alsoTell(known, thread);
    return known;
  }

  async function file(request: ApprovalRequest, context: ToolAskContext): Promise<{ id: string; message: string }> {
    const action = actionOf(o.wolf, request, context);
    const digest = digestOf(action);
    const { thread } = context;
    const intent = { digest, connectionId: action.connectionId, tool: action.tool, ...(thread ? { thread } : {}), at: now() };
    filing.push(digest);
    try {
      ledger.intend(intent);
      let ask: ToolAsk;
      try {
        ({ ask } = await o.hub.file({ action, digest, ...(thread ? { thread } : {}) }));
      } catch (e) {
        const status = statusOf(e);
        const absent = isAbsent(e);
        if (absent || isFinal(status)) ledger.forget(digest, thread);
        else ledger.intend({ ...intent, answered: true });
        if (absent) throw new ToolAskRefused("Not run: ask first is not available on this hub, so nothing was sent.");
        if (isFinal(status)) throw e;
        const what = status === undefined ? "could not be reached" : `did not confirm the request (${status})`;
        throw new ToolAskRefused(`Not run: the hub ${what}. If it did take the request, the result arrives here. Making the same call again is safe.`);
      }
      if (ask.digest !== digest || digestOf(ask.action) !== digest) {
        ledger.forget(digest, thread);
        throw new ToolAskRefused("Not run: the hub answered with a different request.");
      }
      let known: LedgerEntry | undefined;
      try {
        known = record(ask, action, thread);
      } catch (e) {
        if (e instanceof ToolAskRefused) throw e;
        log(`${ask.id} not recorded (${nameOf(e)})`);
        throw new ToolAskRefused(
          `Not run: the owner has the request (${ask.id}), but this wolf could not record it, so it cannot run until the wolf can write its records. Don't call again.`,
        );
      }
      log(`${ask.id} filed`);
      return { id: ask.id, message: filedMessage(ask, known) };
    } finally {
      filing.splice(filing.indexOf(digest), 1);
    }
  }

  return {
    port: (context: ToolAskContext): ToolAskPort => ({ file: (request) => file(request, context) }),
    open: (): { id: string; thread?: string | undefined }[] => ledger.read().flatMap((e) => (e.phase === "finished" ? [] : [{ id: e.id, thread: e.thread }])),
    refused: (id: string): boolean => UNSENT.has(ledger.get(id)?.outcome?.state ?? ""),
    sync(): Promise<void> {
      running ??= pass().finally(() => (running = undefined));
      return running;
    },
    async drain(): Promise<void> {
      while (jobs.size) await Promise.all(jobs);
    },
  };
}

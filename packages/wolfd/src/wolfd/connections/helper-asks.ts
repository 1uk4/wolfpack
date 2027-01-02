/** This wolf's "Ask first" requests at the locked helper: filed once, polled until they end, told to the asking thread. */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ToolContext, ToolResult } from "@wolfpack/engine/extension";
import { outside, writeAtomic } from "@wolfpack/connections";
import { ToolAskIdSchema, type ToolAskState } from "@wolfpack/protocol";
import { HelperToolNameSchema, ServiceSchema } from "@wolfpack/protocol/helper";
import { askingThread } from "./ask-first.js";
import { askingThreadOf, closeAskRow, raiseAskRow, type AskThread } from "./ask-host.js";
import { denFolder } from "./den-folder.js";
import type { HelperAccess, HelperAsked } from "./helper-access.js";
import { fail, MAY_HAVE_HAPPENED, say } from "./helper-tools.js";

const POLL_MS = 5_000;
const FILE = "helper-asks.json";
/** Above what the helper holds open for one user. */
const OPEN_MAX = 50;
const FILE_MAX_BYTES = 64 * 1024;
/** A request's longest life (24 h), then how long the helper keeps its result (72 h). */
const GIVE_UP_MS = (24 + 72) * 3_600_000;

const OpenSchema = z.strictObject({
  id: ToolAskIdSchema,
  service: ServiceSchema,
  tool: HelperToolNameSchema,
  thread: z.string().min(1).max(200).optional(),
  filedAt: z.number().int().nonnegative(),
});
type Open = z.infer<typeof OpenSchema>;
const FileSchema = z.array(OpenSchema);

const ENDED = new Set<ToolAskState>(["done", "declined", "expired", "void", "not_sent", "unknown"]);
const NOT_RUN = new Set<ToolAskState>(["declined", "expired", "void", "not_sent"]);
const WARNING = "The call may or may not have gone out. Check the service before doing anything else.";
const LOST_REPLY = `UNKNOWN whether the request was filed: it may be waiting for the owner's approval, and it runs if the owner allows it. Its result may not reach this thread; ${MAY_HAVE_HAPPENED}`;

type Ended = Extract<HelperAsked, { status: "state" }> | { status: "gone" | "silent" };

/** Worded as the wolf's own filings are, and never "not run" once the call may have gone out. */
function filedText(id: string, state: ToolAskState): string {
  const said =
    state === "pending"
      ? `Not run. Waiting for the owner (${id}).`
      : state === "approved"
        ? `Not run yet. The owner allowed it and it is about to run (${id}).`
        : state === "sending"
          ? `Allowed by the owner and being run (${id}).`
          : `Filed as ${id}, and it has already ended.`;
  return `${said} Carry on; don't call again; the result will arrive here.`;
}

/** Worded as the other asked calls are; the console reads these words. */
function toldText(e: Open, ended: Ended): string {
  const head = `Service call ${JSON.stringify(e.tool)} of ${e.service}`;
  const marker = `[tool-ask:${e.id}]`;
  if (ended.status !== "state") {
    const why =
      ended.status === "gone" ? "the computer no longer holds this request" : "this request is more than four days old and the computer gave no answer for it";
    return `${head}: UNKNOWN whether it ran. ${WARNING} Reason: ${why}\n${marker}`;
  }
  const { state, result, serviceError } = ended;
  const body = () => {
    if (!result) return "\nIts result is no longer available.";
    const shown = outside(result.text);
    return `${result.truncated || shown.cut ? "\nThe result is cut." : ""}\n${shown.text}`;
  };
  const said = {
    done: () => `${head} ran after the owner allowed it${serviceError ? ", and the service answered with an error" : ""}.${body()}`,
    // The helper says `declined` for every request no longer wanted, withdrawn ones too.
    declined: () => `${head} was not run. The owner did not allow it, or it was cancelled.`,
    expired: () => `${head} was not run: it expired.`,
    void: () => `${head} was not run: the request was withdrawn.`,
    not_sent: () => `${head} was not sent.`,
    unknown: () => `${head}: UNKNOWN whether it ran. ${WARNING}`,
  }[state as "done" | "declined" | "expired" | "void" | "not_sent" | "unknown"]();
  return `${said}\n${marker}`;
}

export interface HelperAsksOptions {
  den: string;
  wolf: string;
  helper: Pick<HelperAccess, "ask" | "asked">;
  threads: () => ReadonlyMap<string, AskThread> | undefined;
  log: (line: string) => void;
  pollMs?: number | undefined;
}

export type HelperAsks = ReturnType<typeof createHelperAsks>;

export function createHelperAsks(o: HelperAsksOptions) {
  const folder = denFolder(o.den);
  const log = (line: string) => o.log(`helper asks: ${line}`);
  const nameOf = (e: unknown) => (e instanceof Error ? e.name : "error");
  const raised = new Map<string, { id: string; at: AskThread }>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let lastSilent: string | undefined;
  let stopping = new AbortController();

  function load(): Open[] {
    const path = join(folder.path, FILE);
    try {
      if (statSync(path).size > FILE_MAX_BYTES) throw new RangeError("too large");
      // A longer list is cut, not refused: refusing it would lose every waiting result.
      return FileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).slice(-OPEN_MAX);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`the list of waiting requests cannot be read, so it starts empty (${nameOf(e)})`);
      return [];
    }
  }
  let open = load();
  let filing = 0;

  function save(): void {
    try {
      folder.keepHere();
      mkdirSync(folder.path, { recursive: true, mode: 0o700 });
      writeAtomic(folder.path, FILE, JSON.stringify(open));
    } catch (e) {
      log(`the list of waiting requests cannot be saved, so a restart forgets it (${nameOf(e)})`);
    }
  }

  const keyOf = (e: Open) => `${e.id} ${e.thread ?? ""}`;
  const threadOf = (e: Open) => askingThreadOf(o.threads(), o.wolf, e.thread);

  function row(e: Open): void {
    const at = threadOf(e);
    const shown = raised.get(keyOf(e));
    if (!at || at === shown?.at) return;
    try {
      if (shown) closeAskRow(shown.at, e.id, "skipped");
      raiseAskRow(at, e.id);
      raised.set(keyOf(e), { id: e.id, at });
    } catch (error) {
      log(`a chat row could not be shown (${nameOf(error)})`);
    }
  }

  async function tell(e: Open, ended: Ended): Promise<void> {
    const at = threadOf(e);
    if (!at || stopping.signal.aborted) return;
    if (!at.hasSaid("Service call ", `[tool-ask:${e.id}]`)) await at.submit(toldText(e, ended), "followUp", [], { origin: "system" });
    open = open.filter((other) => keyOf(other) !== keyOf(e));
    save();
    const shown = raised.get(keyOf(e));
    if (shown) closeAskRow(shown.at, shown.id, ended.status === "state" && NOT_RUN.has(ended.state) ? "skipped" : "answered");
    raised.delete(keyOf(e));
  }

  async function pass(): Promise<void> {
    const answers = new Map<string, HelperAsked>();
    // A helper that hangs is waited for once a round. The next round starts behind that request, so none is starved.
    let silent = false;
    const from = open.findIndex((e) => keyOf(e) === lastSilent) + 1;
    for (const e of [...open.slice(from), ...open.slice(0, from)]) {
      if (stopping.signal.aborted) return;
      row(e);
      const known = answers.get(e.id);
      // Not asked in this round, so not aged either: the helper may hold its result.
      if (!known && silent) continue;
      const answer = known ?? (await o.helper.asked(e.id, stopping.signal));
      answers.set(e.id, answer);
      if (!known && answer.status === "later" && answer.silent) {
        silent = true;
        lastSilent = keyOf(e);
      }
      if (answer.status === "state" && !ENDED.has(answer.state)) continue;
      // Only after asking: a real answer wins, however old the request is.
      if (answer.status === "later" && Date.now() - e.filedAt <= GIVE_UP_MS) continue;
      const ended: Ended = answer.status === "later" ? { status: "silent" } : answer;
      await tell(e, ended).catch((error) => log(`${e.id} waits to be told (${nameOf(error)})`));
    }
  }

  function tick(): void {
    running ??= pass()
      .catch((e) => log(`waiting requests could not be checked (${nameOf(e)})`))
      .finally(() => (running = undefined));
  }

  async function request(service: string, tool: string, args: unknown, c: ToolContext): Promise<[ToolResult, string]> {
    const thread = await askingThread(o.den, c);
    if (c.signal?.aborted) return [fail("Not sent: the turn was stopped."), "stopped"];
    // The signal ends only the wait for a place: a request already being sent is read to its end.
    const filed = await o.helper.ask(service, tool, args, thread, c.signal);
    if (filed.status === "refused") return [fail(`Not sent: ${filed.why}.`), "refused"];
    if (filed.status === "unknown") return [fail(LOST_REPLY), "unknown"];
    // The same request asked for again keeps its first time.
    const filedAt = open.find((e) => e.id === filed.id)?.filedAt ?? Date.now();
    const entry: Open = { id: filed.id, service, tool, filedAt, ...(thread ? { thread } : {}) };
    if (!open.some((e) => keyOf(e) === keyOf(entry))) {
      open = [...open, entry];
      save();
    }
    row(entry);
    return [say(filedText(filed.id, filed.state)), "asked"];
  }

  return {
    async file(service: string, tool: string, args: unknown, c: ToolContext): Promise<[ToolResult, string]> {
      // The place is taken before the first await, so calls made at once cannot go past the limit.
      if (open.length + filing >= OPEN_MAX) return [fail("Not sent: too many requests are already waiting for the owner."), "refused"];
      filing++;
      try {
        return await request(service, tool, args, c);
      } finally {
        filing--;
      }
    },
    start(): void {
      stopping = new AbortController();
      for (const e of open) row(e);
      timer = setInterval(tick, o.pollMs ?? POLL_MS);
      timer.unref();
    },
    async stop(): Promise<void> {
      stopping.abort();
      clearInterval(timer);
      await running;
    },
  };
}

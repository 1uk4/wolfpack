import { createToolAskLedger, createToolAsks } from "@wolfpack/connections/tool-asks";
import { definitionHash } from "@wolfpack/gateway";
import {
  canonicalArgsJson,
  ConnectionKindSchema,
  TOOL_ASK_DECLINED_REFUSAL_MS,
  TOOL_ASKS_FINISHED_KEPT,
  TOOL_ASKS_LISTED_MS,
  TOOL_ASKS_OPEN_MAX,
  ToolAskIdSchema,
  ToolAskStateSchema,
  toolAskDigestInput,
  type ToolAsk,
  type ToolAskAction,
  type ToolAskState,
} from "@wolfpack/protocol";
import { HELPER_ASKS_MAX, HelperAskBodySchema, helperAskDigestText, type HelperAskBody } from "@wolfpack/protocol/helper-link";
import { HELPER_NO_SUCH_ASK, HelperResultSchema } from "@wolfpack/protocol/helper-socket";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Config } from "./config.js";
import { isPrivate } from "./platform.js";
import { type State, syncFolder, writeDurably } from "./state.js";
import { sameList } from "./statement.js";
import { ownStatement, sha256Of, wolvesOf } from "./verify.js";

// Under the 24 h an approval may live: its expiry is this helper's clock, its issue time the hub's.
const ASK_LIFETIME = 23 * 60 * 60_000;
const WAITING_ARGS_MAX_BYTES = 1024 * 1024;
const RESULT_MAX_BYTES = 1024 * 1024;

const RecordSchema = z.strictObject({
  id: ToolAskIdSchema,
  wolves: z.array(z.string()),
  service: z.string(),
  kind: ConnectionKindSchema,
  tool: z.string(),
  definition: z.string(),
  address: z.string(),
  keyGeneration: z.string(),
  argsJson: z.string().optional(),
  thread: z.string().optional(),
  digest: z.string(),
  filedAt: z.number(),
  expiresAt: z.number(),
  state: ToolAskStateSchema,
  confirmed: z.boolean(),
  attempt: z.string().optional(),
  finishedAt: z.number().optional(),
  why: z.string().optional(),
  serviceError: z.boolean().optional(),
  result: HelperResultSchema.optional(),
  sent: ToolAskStateSchema.optional(),
});
export type AskRecord = z.infer<typeof RecordSchema>;
const FileSchema = z.strictObject({ format: z.literal(1), asks: z.array(RecordSchema) });

class AskRefused extends Error {
  readonly status = 409;
}
/** The hub has the ask, so it may still run: never to be read as refused. */
export class AskUnsure extends Error {}

const HUB_DID_NOT_TAKE = "the hub did not take the request, nothing was sent";
const HUB_DID_NOT_CONFIRM = "the hub did not confirm the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing";
const HUB_CANNOT_NOW = "the hub cannot take the request right now, nothing was sent to the service; try again later";
const NOT_SAVED = "the helper could not save the request, nothing was sent to the service; the owner may still see it, and approving it runs nothing";

function whyNotFiled(answered: number | "no link" | "no reply"): string {
  if (answered === 503) return HUB_CANNOT_NOW;
  const refused = answered === "no link" || (typeof answered === "number" && answered >= 400 && answered < 500 && answered !== 408);
  return refused ? HUB_DID_NOT_TAKE : HUB_DID_NOT_CONFIRM;
}

const ENGINE_REFUSALS = new Set(["the arguments are over 16 KiB", "the arguments contain the service key", "the arguments are nested too deeply"]);

export const filingRefusal = (error: unknown): string =>
  error instanceof AskRefused || (error instanceof Error && ENGINE_REFUSALS.has(error.message)) ? error.message : "the call cannot be filed";
const conflict = (status = 409) => Object.assign(new Error("refused"), { status });

const isOpen = (state: ToolAskState) => state === "pending" || state === "approved" || state === "sending";
const folderOf = (stateDir: string) => join(stateDir, "asks");
const fileOf = (stateDir: string, user: string) => join(folderOf(stateDir), `${user}.json`);

function makeFolder(path: string): void {
  try {
    mkdirSync(path);
    chmodSync(path, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

function assertPrivate(path: string, kind: "file" | "dir"): undefined {
  if (!isPrivate(path, kind)) throw new Error("the asks cannot be trusted");
}

function load(stateDir: string, user: string): AskRecord[] {
  const path = fileOf(stateDir, user);
  try {
    assertPrivate(path, "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return FileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).asks;
}

function prune(asks: AskRecord[], now: number): AskRecord[] {
  const done = asks.filter((a) => !isOpen(a.state)).sort((a, b) => b.finishedAt! - a.finishedAt!);
  const kept = new Set([...done.filter((a) => a.sent !== a.state), ...done.filter((a) => a.sent === a.state)].slice(0, TOOL_ASKS_FINISHED_KEPT));
  let bytes = 0;
  for (const a of done) {
    if (a.sent === a.state) delete a.argsJson;
    if (!a.result) continue;
    bytes += Buffer.byteLength(a.result.text);
    if (bytes > RESULT_MAX_BYTES || a.finishedAt! + TOOL_ASKS_LISTED_MS <= now) delete a.result;
  }
  return asks.filter((a) => isOpen(a.state) || kept.has(a));
}

function store(stateDir: string, user: string, asks: AskRecord[]): void {
  const path = fileOf(stateDir, user);
  makeFolder(folderOf(stateDir));
  assertPrivate(folderOf(stateDir), "dir");
  rmSync(`${path}.tmp`, { force: true });
  writeDurably(`${path}.tmp`, JSON.stringify({ format: 1, asks: prune(asks, Date.now()) }));
  renameSync(`${path}.tmp`, path);
  syncFolder(folderOf(stateDir));
}

const finish = (a: AskRecord, state: ToolAskState, why?: string) => Object.assign(a, { state, finishedAt: Date.now(), ...(why ? { why } : {}) });

export function voidAllAsks(stateDir: string): void {
  let names: string[];
  try {
    names = readdirSync(folderOf(stateDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const user = name.slice(0, -".json".length);
    let asks: AskRecord[];
    try {
      asks = load(stateDir, user);
    } catch {
      // Set aside under a name nothing reads, so none of them can run; if that fails, so does the enrolment.
      renameSync(fileOf(stateDir, user), `${fileOf(stateDir, user)}.unreadable`);
      continue;
    }
    for (const a of asks) {
      if (isOpen(a.state)) finish(a, a.state === "sending" ? "unknown" : "void", "changed");
      a.sent = a.state;
    }
    store(stateDir, user, asks);
  }
}

const argsOf = (a: AskRecord) => a.argsJson ?? "{}";

const actionOf = (user: string, a: AskRecord): ToolAskAction => ({
  wolf: user,
  connectionId: a.service,
  service: a.kind,
  origin: new URL(a.address).origin,
  tool: a.tool,
  definitionHash: a.definition,
  credentialGeneration: a.keyGeneration,
  argsJson: argsOf(a),
  summary: "",
  emailGuests: false,
});

const bodyOf = (user: string, a: AskRecord): HelperAskBody => ({
  id: a.id,
  user,
  service: a.service,
  tool: a.tool,
  definition: a.definition,
  argsJson: argsOf(a),
  address: a.address,
  keyGeneration: a.keyGeneration,
  ...(a.thread === undefined ? {} : { thread: a.thread }),
  state: a.state,
  filedAt: a.filedAt,
  expiresAt: a.expiresAt,
  ...(a.why === undefined ? {} : { reason: a.why }),
  ...(a.state === "done" ? { serviceError: a.serviceError === true } : {}),
});

const toolAsk = (user: string, a: AskRecord, state: ToolAskState = a.state): ToolAsk => {
  const action = actionOf(user, a);
  return {
    id: a.id,
    action,
    digest: definitionHash(toolAskDigestInput(action)),
    ...(a.thread === undefined ? {} : { thread: a.thread }),
    state,
    filedAt: new Date(a.filedAt).toISOString(),
    expiresAt: new Date(a.expiresAt).toISOString(),
    ...(a.attempt === undefined ? {} : { attempt: a.attempt }),
  };
};

type ToolAsksOptions = Parameters<typeof createToolAsks>[0];

export interface AskHost {
  config: Config;
  stateDir: string;
  state(): State | undefined;
  ready(): boolean;
  stale(user: string, ask: AskRecord): boolean;
  useApproval(id: string): boolean;
  inTurn<T>(act: () => Promise<T>): Promise<T>;
  reserve(user: string): (() => void) | undefined;
  run<T>(user: string, service: string, generation: string, fn: (signal: AbortSignal) => Promise<T>, seen: { why?: string }): Promise<T | undefined>;
  toolHash(user: string): ToolAsksOptions["toolHash"];
  runFor(user: string): ToolAsksOptions["runFor"];
  put(body: HelperAskBody): Promise<number | undefined>;
  log(user: string, line: string): void;
}

export function createAsks(host: AskHost) {
  const { config, stateDir } = host;
  const users = () => config.wolves.map((w) => w.user);
  const filing = new Set<string>();
  const handedOver = new Set<string>();
  const turns = new Map<string, Promise<unknown>>();
  const reserved = new Map<string, () => void>();
  const whys = new Map<string, string>();

  const approval = (id: string) => host.state()?.approvals?.find((a) => a.id === id);
  const statementIn = (a: { statement: string; signature: string }) => {
    const found = ownStatement(config, a);
    return found?.change.kind === "approval" ? { ...found, digest: found.change.digest } : undefined;
  };
  const approved = (id: string) => {
    const found = approval(id);
    return found !== undefined && (statementIn(found)?.expiresAt ?? 0) > Date.now();
  };
  const viewOf = (a: AskRecord): ToolAskState => (a.state === "pending" && approved(a.id) ? "approved" : a.state);
  const contractDigest = (user: string, a: AskRecord) => sha256Of(helperAskDigestText(bodyOf(user, a)));

  function current(user: string): AskRecord[] {
    const found = load(stateDir, user);
    const asks = found.filter((a) => a.confirmed || filing.has(a.id));
    let changed = asks.length < found.length;
    const usable = host.state() !== undefined;
    for (const a of asks) {
      if (a.result && a.finishedAt! + TOOL_ASKS_LISTED_MS <= Date.now()) changed = true;
      if (a.state !== "pending") continue;
      if (a.expiresAt <= Date.now()) finish(a, "expired");
      else if (usable && host.stale(user, a)) finish(a, "void", "changed");
      else continue;
      changed = true;
    }
    if (changed) store(stateDir, user, asks);
    return asks;
  }

  const change = (user: string, id: string, patch: (a: AskRecord) => void): void => {
    const asks = current(user);
    const found = asks.find((a) => a.id === id);
    if (!found) return;
    patch(found);
    store(stateDir, user, asks);
  };

  function mayBeKept(user: string, id: string): boolean {
    try {
      return load(stateDir, user).some((a) => a.id === id && a.confirmed);
    } catch {
      return true;
    }
  }

  async function file(user: string, action: ToolAskAction, thread: string | undefined): Promise<{ ask: ToolAsk }> {
    const asks = current(user);
    const digest = definitionHash(toolAskDigestInput(action));
    const same = asks.find((a) => a.digest === digest && isOpen(a.state));
    if (same) {
      handedOver.add(user);
      return { ask: toolAsk(user, same) };
    }
    const now = Date.now();
    if (asks.some((a) => a.digest === digest && a.state === "declined" && a.finishedAt! > now - TOOL_ASK_DECLINED_REFUSAL_MS))
      throw new AskRefused("the owner declined this call");
    // Another user's unreadable file stops that user only.
    const openOf = (u: string) => {
      try {
        return current(u).filter((a) => isOpen(a.state));
      } catch {
        return [];
      }
    };
    const open = users().flatMap(openOf);
    const bytes = open.reduce((sum, a) => sum + Buffer.byteLength(argsOf(a)), Buffer.byteLength(action.argsJson));
    if (asks.filter((a) => isOpen(a.state)).length >= TOOL_ASKS_OPEN_MAX || open.length >= HELPER_ASKS_MAX || bytes > WAITING_ARGS_MAX_BYTES)
      throw new AskRefused("too many calls are waiting for the owner");
    const state = host.state();
    const address = state?.users.find((u) => u.user === user)?.services.find((s) => s.service === action.connectionId)?.connection.address;
    if (address === undefined) throw new AskRefused("the call cannot be filed");
    const record: AskRecord = {
      id: `ask-${randomUUID()}`,
      wolves: wolvesOf(config, user) ?? [],
      service: action.connectionId,
      kind: action.service,
      tool: action.tool,
      definition: action.definitionHash,
      address,
      keyGeneration: action.credentialGeneration,
      argsJson: action.argsJson,
      ...(thread === undefined ? {} : { thread }),
      digest,
      filedAt: now,
      expiresAt: now + ASK_LIFETIME,
      state: "pending",
      confirmed: false,
    };
    const body = HelperAskBodySchema.safeParse(bodyOf(user, record));
    if (!body.success) throw new AskRefused("the call cannot be filed");
    filing.add(record.id);
    try {
      store(stateDir, user, [...asks, record]);
      const answered = await host.put(body.data).then(
        (status) => status ?? "no link",
        () => "no reply" as const,
      );
      if (answered !== 200) {
        try {
          store(
            stateDir,
            user,
            current(user).filter((a) => a.id !== record.id),
          );
        } catch {}
        throw new AskRefused(whyNotFiled(answered));
      }
      try {
        const held = current(user);
        const mine = held.find((a) => a.id === record.id);
        if (mine) {
          mine.confirmed = true;
          store(stateDir, user, held);
          handedOver.add(user);
          return { ask: toolAsk(user, mine) };
        }
      } catch (error) {
        // A confirmed record on the disk can still run, and so can one that cannot be read.
        if (mayBeKept(user, record.id)) {
          handedOver.add(user);
          throw error;
        }
      }
      throw new AskRefused(NOT_SAVED);
    } finally {
      filing.delete(record.id);
    }
  }

  const authorize = (user: string, id: string, claim: { attempt: string; digest: string }): Promise<ToolAsk> =>
    // In turn with the changes: one still being applied would save the state with this approval in it again.
    host.inTurn(async () => {
      const found = current(user).find((a) => a.id === id);
      if (!found) throw conflict(404);
      const held = approval(id);
      const signed = held && statementIn(held);
      if (
        found.state !== "pending" ||
        !host.ready() ||
        !signed ||
        signed.expiresAt <= Date.now() ||
        signed.user !== user ||
        !sameList(signed.wolves, wolvesOf(config, user) ?? []) ||
        signed.digest !== contractDigest(user, found) ||
        claim.digest !== found.digest
      )
        throw conflict();
      // The place first, then the approval is removed, then `sending`: a stop in between sends nothing.
      const release = host.reserve(user);
      if (!release) throw conflict();
      try {
        if (!host.useApproval(id)) throw conflict();
        change(user, id, (a) => Object.assign(a, { state: "sending", attempt: claim.attempt }));
      } catch (error) {
        release();
        throw error;
      }
      reserved.set(id, release);
      return toolAsk(user, { ...found, attempt: claim.attempt }, "sending");
    });

  function engineOf(user: string) {
    const path = join(folderOf(stateDir), user);
    const ledger = createToolAskLedger({
      path,
      keepHere() {
        makeFolder(folderOf(stateDir));
        makeFolder(path);
        assertPrivate(folderOf(stateDir), "dir");
      },
      assertKeptHere: () => assertPrivate(path, "dir"),
    });
    return createToolAsks({
      ledger,
      wolf: user,
      hub: {
        file: ({ action, thread }) => file(user, action, thread),
        list: async () => ({ asks: current(user).map((a) => toolAsk(user, a, viewOf(a))) }),
        report: async () => {},
      },
      authorize: (id, claim) => authorize(user, id, claim),
      withConnection: async (service, generation, fn, id) => {
        const release = reserved.get(id!);
        if (!release) return undefined;
        reserved.delete(id!);
        release();
        const seen: { why?: string } = {};
        try {
          return await host.run(user, service, generation, fn, seen);
        } finally {
          if (seen.why) whys.set(id!, seen.why);
        }
      },
      toolHash: host.toolHash(user),
      runFor: host.runFor(user),
      ready: () => host.ready(),
      settled: async ({ id, outcome, result }) => {
        reserved.get(id)?.();
        reserved.delete(id);
        change(user, id, (a) => {
          if (a.state !== "pending" && a.state !== "sending") return;
          const { state, serviceError } = outcome!;
          finish(a, state, state === "not_sent" ? (whys.get(id) ?? "not-sent") : state === "unknown" ? "unsure" : undefined);
          if (state !== "done") return;
          a.serviceError = serviceError === true;
          if (result) a.result = { text: result.text, isError: a.serviceError, truncated: result.truncated };
        });
        whys.delete(id);
      },
      log: (line) => host.log(user, line),
    });
  }

  const engines = new Map<string, ReturnType<typeof createToolAsks>>();
  const engine = (user: string) => {
    let found = engines.get(user);
    if (!found) engines.set(user, (found = engineOf(user)));
    return found;
  };

  const eachUser = (act: (user: string) => void) => {
    for (const user of users()) {
      try {
        act(user);
      } catch {
        host.log(user, "tool asks: the asks cannot be read or saved");
      }
    }
  };

  return {
    file(user: string, context: Parameters<ReturnType<typeof createToolAsks>["port"]>[0], connectionId: string, tool: string, args: object) {
      const request = { connectionId, tool, args: args as Record<string, unknown>, summary: "", emailGuests: false };
      const next = (turns.get(user) ?? Promise.resolve()).then(async () => {
        handedOver.delete(user);
        try {
          return await engine(user).port(context).file(request);
        } catch (error) {
          throw handedOver.has(user) ? new AskUnsure() : error;
        }
      });
      turns.set(
        user,
        next.catch(() => {}),
      );
      return next;
    },

    asked(user: string, id: string) {
      const found = current(user).find((a) => a.id === id);
      if (!found || !sameList(found.wolves, wolvesOf(config, user) ?? [])) return { ok: false as const, error: HELPER_NO_SUCH_ASK };
      const done = found.state === "done";
      return {
        ok: true as const,
        id,
        state: viewOf(found),
        ...(done ? { serviceError: found.serviceError === true } : {}),
        ...(done && found.result && found.finishedAt! + TOOL_ASKS_LISTED_MS > Date.now() ? { result: found.result } : {}),
      };
    },

    pending(user: string, digest: string): string | undefined {
      try {
        return current(user).find((a) => a.state === "pending" && a.confirmed && contractDigest(user, a) === digest)?.id;
      } catch {
        return undefined;
      }
    },

    sweep: () => eachUser((user) => void current(user)),

    declined(ids: string[]): void {
      eachUser((user) => {
        const asks = current(user);
        const refused = asks.filter((a) => a.state === "pending" && ids.includes(a.id));
        for (const a of refused) finish(a, "declined");
        if (refused.length) store(stateDir, user, asks);
      });
    },

    reports(): HelperAskBody[] {
      const bodies: HelperAskBody[] = [];
      eachUser((user) => {
        for (const a of current(user)) if (a.confirmed && a.state !== "pending" && a.sent !== a.state) bodies.push(bodyOf(user, a));
      });
      return bodies;
    },

    taken({ user, id, state }: HelperAskBody): void {
      eachUser((u) => {
        if (u === user) change(u, id, (a) => (a.sent = state));
      });
    },

    open(): boolean {
      let open = false;
      eachUser((user) => (open ||= current(user).some((a) => isOpen(a.state))));
      return open;
    },

    async sync(): Promise<void> {
      if (!host.ready()) return;
      for (const user of users()) {
        try {
          current(user);
          await engine(user).sync();
        } catch {
          host.log(user, "tool asks: a round failed");
        }
      }
    },

    async drain(): Promise<void> {
      for (const e of engines.values()) await e.drain();
    },
  };
}

export const isArgsObject = (args: unknown): args is object => {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return false;
  try {
    canonicalArgsJson(args);
    return true;
  } catch {
    return false;
  }
};

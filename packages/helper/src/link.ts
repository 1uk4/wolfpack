import { helperFingerprint, helperTokenSealContext, unseal } from "@wolfpack/client/runtime";
import { createHash, createPublicKey, type KeyObject, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as giveWay } from "node:timers/promises";
import {
  HELPER_DELIVERY_MAX_BYTES,
  HelperDeliveryResponseSchema,
  HelperEnrolBodySchema,
  HelperEnrolResponseSchema,
  HelperTokenSchema,
  HubKeyFingerprintSchema,
  type HelperAckBody,
  type HelperAskBody,
} from "@wolfpack/protocol/helper-link";
import { voidAllAsks } from "./asks.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { EnrolAnswer } from "./enrol-answer.js";
import { HUB_BEHIND, HUB_REFUSED } from "./install/layout.js";
import { record } from "./outcomes.js";
import { isPrivate } from "./platform.js";
import type { createService } from "./service.js";
import { boundTo, loadState, saveState, type State, statementOf, syncFolder, writeDurably } from "./state.js";
import { IdSchema } from "./statement.js";

const TIMEOUT = 30_000;
const EVERY = 30_000;
const SLOWEST = 5 * 60_000;
const CATALOGUE_EVERY = 60 * 60_000;
const CATALOGUE_AGAIN = 5 * 60_000;
const FETCHES_A_ROUND = 100;
const SMALL_REPLY = 16 * 1024;
const WHILE_ASKS_ARE_OPEN = 5_000;

const linkFile = (dir: string) => join(dir, "link.json");
const preparedFile = (dir: string) => join(dir, "enrolment.json");
const LinkSchema = z.strictObject({ format: z.literal(1), url: z.string(), token: HelperTokenSchema, bound: z.string() });
export type Link = z.infer<typeof LinkSchema>;
const PreparedSchema = z.strictObject({ format: z.literal(1), helperId: IdSchema, link: LinkSchema });

function readPrivate<T>(path: string, schema: z.ZodType<T>): T | undefined {
  try {
    if (!isPrivate(path, "file")) throw new Error();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("the hub link cannot be trusted");
  }
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    throw new Error("the hub link cannot be read");
  }
}

function writePrivate(stateDir: string, path: string, value: unknown): void {
  const temp = `${path}.tmp`;
  rmSync(temp, { force: true });
  writeDurably(temp, JSON.stringify(value));
  renameSync(temp, path);
  syncFolder(stateDir);
}

export const readLink = (stateDir: string): Link | undefined => readPrivate(linkFile(stateDir), LinkSchema);

// A hub that continues its record is still owed every answer, and hears of each change dropped here. Another one ignores IDs it does not know.
function unanswered(before: State, after: State): State {
  const owed = { ...after, outcomes: (before.outcomes ?? []).filter((o) => !o.sent) };
  return before.waiting
    .map(statementOf)
    .reduce<State>((next, { changeId, expiresAt }) => record(next, { changeId, outcome: "refused", code: "computer-changed", expiresAt }), owed);
}

export function takeEnrolment(stateDir: string, helperId: string): void {
  const prepared = readPrivate(preparedFile(stateDir), PreparedSchema);
  if (prepared?.helperId !== helperId) return;
  const loaded = loadState(stateDir);
  if (!loaded.ok) return;
  // Only once: a second reset would take the version back.
  if (loaded.state.helperId !== helperId) {
    const connected = loaded.state.users.flatMap(({ user, services }) => services.map(({ service }) => `${user} ${service}`));
    const localDisconnects = loaded.state.localDisconnects.filter((d) => !connected.includes(`${d.user} ${d.service}`));
    voidAllAsks(stateDir);
    const reset = { ...loaded.state, helperId, version: 0, used: [], waiting: [], localDisconnects, outcomes: [], boundTo: "", approvals: [] };
    saveState(stateDir, unanswered(loaded.state, reset));
  }
  writePrivate(stateDir, linkFile(stateDir), prepared.link);
  markHub(stateDir, "refused", false);
  markHub(stateDir, "behind", false);
  rmSync(preparedFile(stateDir), { force: true });
  syncFolder(stateDir);
}

export type HubMark = "refused" | "behind";

export function markHub(stateDir: string, mark: HubMark, on: boolean): void {
  const path = join(stateDir, mark === "refused" ? HUB_REFUSED : HUB_BEHIND);
  try {
    if (on) writeFileSync(path, "");
    else rmSync(path, { force: true });
  } catch {}
}

export class EnrolError extends Error {}

export function hubAddress(text: string): string {
  let url: URL | undefined;
  try {
    url = new URL(text);
  } catch {}
  const local = url && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local)))
    throw new EnrolError("the hub's address must start with https://");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

class BadReply extends Error {}

async function ask(
  url: string,
  method: string,
  token: string | undefined,
  body: unknown,
  max: number,
  stop?: AbortSignal,
): Promise<{ status: number; body?: unknown }> {
  const timeout = AbortSignal.timeout(TIMEOUT);
  const response = await fetch(url, {
    method,
    redirect: "error",
    signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
    headers: { "Content-Type": "application/json", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    return { status: response.status };
  }
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > max) throw new BadReply();
      chunks.push(chunk);
    }
    return { status: 200, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch (error) {
    if (timeout.aborted) throw error;
    throw new BadReply();
  }
}

export interface Enrolment {
  url: string;
  fingerprint: string;
  code: string;
}

const UNUSABLE = "the hub's reply cannot be used; check the address";

function hubKeyOf(body: unknown): { hubKey: string; sealedToken: string; key: KeyObject } {
  try {
    const reply = HelperEnrolResponseSchema.parse(body);
    return { ...reply, key: createPublicKey(reply.hubKey) };
  } catch {
    throw new EnrolError(UNUSABLE);
  }
}

/** The helper gets a new ID, so that nothing signed for an earlier enrolment is taken again. Its connections and blocks stay. */
export async function enrol(stateDir: string, config: Pick<Config, "hostId" | "wolves">, { url, fingerprint, code }: Enrolment) {
  const address = hubAddress(url);
  const wanted = HubKeyFingerprintSchema.safeParse(fingerprint);
  if (!wanted.success) throw new EnrolError("that is not a fingerprint: 64 characters, 0-9 and a-f");
  const loaded = loadState(stateDir);
  if (!loaded.ok) throw new EnrolError(loaded.reason);
  const helperId = randomUUID();
  const body = HelperEnrolBodySchema.safeParse({ code, hostId: config.hostId, helperId, publicKey: loaded.publicKey, wolves: config.wolves });
  if (!body.success) throw new EnrolError("that is not an enrolment code");
  const reply = await ask(`${address}/v1/helper/enrol`, "POST", undefined, body.data, SMALL_REPLY).catch((error: unknown) => {
    throw new EnrolError(error instanceof BadReply ? UNUSABLE : "the hub could not be reached");
  });
  if (reply.status === 429 || reply.status >= 500) throw new EnrolError("the hub cannot take an enrolment right now; try again in a minute");
  if (reply.status === 409)
    throw new EnrolError(
      "a record on the hub cannot be read; its log says which. On the hub run: hubd helper revoke <id>, then use a new code. Revoking it cannot name the keys still held on that helper's computer",
    );
  if (reply.status !== 200) throw new EnrolError("the hub did not take the code; check the address, or make a new code on the hub");
  const { hubKey, sealedToken, key } = hubKeyOf(reply.body);
  const actual = createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
  if (key.asymmetricKeyType !== "ed25519" || actual !== wanted.data)
    throw new EnrolError("the hub's key does not have that fingerprint. Nothing was kept. Check the address and the fingerprint, then use a new code");
  let token: string;
  try {
    const opened = await unseal(loaded.privateKey, sealedToken, helperTokenSealContext({ hostId: config.hostId, helperId }));
    token = HelperTokenSchema.parse(opened.key);
  } catch {
    throw new EnrolError("the helper could not open the hub's token. Nothing was changed, and an earlier link stays in force. Use a new code");
  }
  const bound = boundTo({ format: 1, ...config, helperId, hubKey: key });
  const link: Link = { format: 1, url: address, token, bound };
  writePrivate(stateDir, preparedFile(stateDir), { format: 1, helperId, link });
  const held = loaded.state.users.flatMap(({ user, services }) => services.map(({ service }) => ({ user, service })));
  return { helperId, hubKey, helperKeyFingerprint: await helperFingerprint(loaded.publicKey), held } satisfies EnrolAnswer;
}

export type LinkedService = Pick<ReturnType<typeof createService>, "deliver" | "outbox" | "taken" | "report" | "connections" | "catalogue"> & {
  asks?: Pick<ReturnType<typeof createService>["asks"], "declined" | "reports" | "taken" | "open" | "sync">;
};

class Refused extends Error {}

const isFinal = (status: number) => status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);

export function createLink({
  link,
  service,
  log,
  every = EVERY,
  mark = () => {},
}: {
  link: Pick<Link, "url" | "token">;
  service: LinkedService;
  log: (line: string) => void;
  every?: number;
  mark?: (mark: HubMark, on: boolean) => void;
}) {
  const stopping = new AbortController();
  let said: string | undefined;
  const say = (reason: string) => {
    if (reason !== said) {
      try {
        log(JSON.stringify({ op: "hub", reason }));
      } catch {}
    }
    said = reason;
  };

  const send = async (method: string, path: string, body?: unknown, max = SMALL_REPLY) => {
    const reply = await ask(`${link.url}/v1/helper/${path}`, method, link.token, body, max, stopping.signal);
    if (reply.status === 401) throw new Refused();
    return reply;
  };
  const hand = async (method: string, path: string, body: unknown): Promise<boolean | undefined> => {
    try {
      return (await send(method, path, body)).status === 200;
    } catch (error) {
      if (error instanceof Refused) throw error;
      return error instanceof BadReply ? false : undefined;
    }
  };
  const answer = async (ack: HelperAckBody) => {
    const taken = await hand("POST", "ack", ack);
    if (taken) await service.taken(ack);
    return taken;
  };

  const putAsk = async (body: HelperAskBody): Promise<number> => {
    const status = await send("PUT", "ask", body).then(
      (reply) => reply.status,
      (error: unknown) => {
        if (error instanceof Refused) return 401;
        throw error;
      },
    );
    if (status === 200) soon();
    return status;
  };

  const catalogues = new Map<string, { stamp: string; due: number }>();
  const dueLists = () => {
    const open = service.connections().map((c) => ({ ...c, name: `${c.user} ${c.service}` }));
    const names = new Set(open.map((c) => c.name));
    for (const name of catalogues.keys()) if (!names.has(name)) catalogues.delete(name);
    return open
      .map((c) => ({ ...c, changed: catalogues.get(c.name)?.stamp !== c.stamp, due: catalogues.get(c.name)?.due ?? 0 }))
      .filter((c) => c.changed || c.due <= Date.now())
      .sort((a, b) => Number(b.changed) - Number(a.changed) || a.due - b.due);
  };
  let publishing = false;
  const publish = async () => {
    if (publishing) return;
    publishing = true;
    try {
      for (let [next] = dueLists(); next && !stopping.signal.aborted; [next] = dueLists()) {
        let sent = false;
        try {
          const body = await service.catalogue(next.user, next.service);
          const about = { user: next.user, service: next.service };
          if (body && !stopping.signal.aborted) {
            const reply = await send("PUT", "catalogue", "failed" in body ? { ...about, ...body } : body);
            sent = !("failed" in body) && reply.status === 200;
          }
        } catch {}
        catalogues.set(next.name, { stamp: next.stamp, due: Date.now() + (sent ? CATALOGUE_EVERY : CATALOGUE_AGAIN) });
        await giveWay();
      }
    } finally {
      publishing = false;
    }
  };

  let told = { what: "", at: 0 };
  const exchange = async (): Promise<"ok" | "unsent" | "retry"> => {
    let sent = true;
    // At the first answer that hangs, stop sending: the fetch may bring a disconnect.
    for (const ack of await service.outbox()) {
      const taken = await answer(ack);
      sent &&= taken === true;
      if (taken === undefined) break;
    }
    for (let fetched = 0; fetched < FETCHES_A_ROUND; fetched++) {
      const reply = await send("GET", "changes", undefined, HELPER_DELIVERY_MAX_BYTES);
      if (reply.status !== 200) return "retry";
      let answered = false;
      const delivery = HelperDeliveryResponseSchema.parse(reply.body);
      service.asks?.declined(delivery.declined);
      for (const change of delivery.changes) {
        const ack = await service.deliver(change);
        if (!ack) continue;
        // A version this helper has already passed: the hub may have lost changes it sent before.
        if (ack.outcome === "refused" && ack.code === "wrong-version" && (JSON.parse(change.statement) as { version: number }).version <= ack.version) {
          say("the hub may be behind this computer: check whether it was restored from an older copy. Keys are still held on this computer");
          mark("behind", true);
        }
        answered = (await answer(ack)) === true;
        if (!answered) {
          sent = false;
          break;
        }
      }
      if (!answered) break;
    }
    await service.asks?.sync();
    for (const body of service.asks?.reports() ?? []) {
      try {
        const { status } = await send("PUT", "ask", body);
        if (status === 200 || isFinal(status)) service.asks!.taken(body);
        else sent = false;
      } catch (error) {
        if (error instanceof Refused) throw error;
        sent = false;
        // No reply at all: the rest would hang too, and the status still has to go.
        if (!(error instanceof BadReply)) break;
      }
    }
    const status = service.report();
    if (status) {
      // While asks keep the rounds short, an unchanged status keeps its usual pace.
      const what = JSON.stringify(status);
      if (what !== told.what || Date.now() - told.at >= every || !service.asks?.open()) {
        const taken = (await hand("PUT", "status", status)) === true;
        if (taken) told = { what, at: Date.now() };
        sent &&= taken;
      }
    }
    return sent ? "ok" : "unsent";
  };

  const round = async (): Promise<"ok" | "unsent" | "retry" | "refused"> => {
    if (stopping.signal.aborted) return "retry";
    try {
      // A call would tell the hub that this helper works.
      if (!service.report()) {
        say("the helper's state cannot be used; nothing is taken from the hub");
        return "retry";
      }
      const result = await exchange();
      if (result !== "retry") mark("refused", false);
      void publish().catch(() => {});
      say(result === "ok" ? "in touch with the hub" : "the hub did not take everything, trying again");
      return result;
    } catch (error) {
      if (error instanceof Refused) {
        mark("refused", true);
        say(
          "the hub refuses this helper, trying again every 5 minutes. Keys are still held on this computer. Run enrol with a new code, or disconnect them here: /usr/local/lib/wolfpack-helper/confirm disconnect <linux user> <service>",
        );
        return "refused";
      }
      // The error is dropped: it may quote the reply.
      say("the hub cannot be reached or its reply cannot be used, trying again");
      return "retry";
    }
  };

  let timer: NodeJS.Timeout | undefined;
  const soon = () => {
    if (running || !timer || wait !== every) return;
    clearTimeout(timer);
    timer = setTimeout(() => void turn(), Math.min(every, WHILE_ASKS_ARE_OPEN));
  };
  let running = false;
  let again = false;
  let wait = every;
  const turn = async () => {
    clearTimeout(timer);
    if (running) return void (again = true);
    running = true;
    let result: Awaited<ReturnType<typeof round>> = "retry";
    try {
      result = await round();
    } finally {
      running = false;
      wait = result === "refused" ? SLOWEST : result === "retry" ? Math.min(wait * 2, SLOWEST) : every;
      if (!stopping.signal.aborted) {
        const next = result !== "refused" && result !== "retry" && service.asks?.open() ? Math.min(wait, WHILE_ASKS_ARE_OPEN) : wait;
        timer = setTimeout(() => void turn(), again ? 0 : next);
        again = false;
      }
    }
  };

  return {
    round,
    putAsk,
    kick: () => void (stopping.signal.aborted || turn()),
    stop: () => {
      stopping.abort();
      clearTimeout(timer);
    },
  };
}

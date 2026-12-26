/**
 * The machine commands of decided wolf messages: `message.deliver` to the recipient's host, `message.decided` to the sender's. Patterned on
 * pending promotes, but the persisted marker is the message itself (`deliveredAt` / `notifiedAt` missing). Tried at the decision and at the
 * machine's hello, and again on its report frames, at most once per `retryMs` after a failure. A failed command holds back only that wolf's
 * later commands. No command is sent 30 days after the decision (the message stays in the log). The wolfd dedupes by id, so a lost ack is safe.
 */
import { CommandArgsSchemas, type CommandResponse, type WolfMessage } from "@wolfpack/protocol";
import type { WolfMessageStore } from "./wolf-messages.js";

const MAX_AGE_MS = 30 * 86_400_000;
const DRAIN_BOUND_MS = 5_000;

export type MessageCommand =
  | { kind: "message.deliver"; args: { id: string; from: string; to: string; text: string } }
  | { kind: "message.decided"; args: { id: string; from: string; decision: "sent" | "declined"; reason?: string } };

export interface MessageDeliveryDeps {
  store: WolfMessageStore;
  /** The work write queue: every change of the message file goes through it. */
  write: (fn: () => void) => Promise<unknown>;
  hostOf: (wolf: string) => string | undefined;
  run: (host: string, req: MessageCommand) => Promise<{ status: number; body: CommandResponse }>;
  now: () => Date;
  log?: (m: string) => void;
  /** Minimum gap between failed attempts to one host, so a stream of report frames sends one command. Default 15 s. */
  retryMs?: number;
}

export function createMessageDelivery(d: MessageDeliveryDeps) {
  const retryMs = d.retryMs ?? 15_000;
  const running = new Map<string, Promise<void>>();
  /** Hosts asked for again while an attempt ran (the value: forced). */
  const again = new Map<string, boolean>();
  const lastFail = new Map<string, number>();

  /** The commands `host` is still owed. */
  function owed(host: string): { m: WolfMessage; cmd: MessageCommand; field: "deliveredAt" | "notifiedAt" }[] {
    const out: ReturnType<typeof owed> = [];
    for (const m of d.store.owed()) {
      if (d.now().getTime() - Date.parse(m.decidedAt!) > MAX_AGE_MS) continue;
      if (m.status === "sent" && !m.deliveredAt && d.hostOf(m.to) === host)
        out.push({ m, field: "deliveredAt", cmd: { kind: "message.deliver", args: { id: m.id, from: m.from, to: m.to, text: m.text } } });
      if (!m.notifiedAt && d.hostOf(m.from) === host) {
        const decision = m.status as "sent" | "declined";
        const args = { id: m.id, from: m.from, decision, ...(m.reason ? { reason: m.reason } : {}) };
        out.push({ m, field: "notifiedAt", cmd: { kind: "message.decided", args } });
      }
    }
    return out;
  }

  async function attempt(host: string): Promise<void> {
    const failed = new Set<string>();
    for (const { m, cmd, field } of owed(host)) {
      const wolf = field === "deliveredAt" ? m.to : m.from;
      if (failed.has(wolf)) continue;
      // A command its machine could never parse is not sent, and holds back nothing behind it.
      if (!CommandArgsSchemas[cmd.kind].safeParse(cmd.args).success) {
        d.log?.(`hubd: wolf message ${m.id}: ${cmd.kind} does not fit its schema; not sent`);
        continue;
      }
      const res = await d.run(host, cmd);
      if (res.body.ok) await d.write(() => d.store.mark(m.id, field));
      else failed.add(wolf);
    }
    if (failed.size) lastFail.set(host, d.now().getTime());
    else lastFail.delete(host);
  }

  /** Try everything `host` is owed; one attempt at a time per host. `force`: a new decision or a machine that just came online. */
  function deliver(host: string, opts?: { force?: boolean }): Promise<void> {
    const force = opts?.force === true;
    const current = running.get(host);
    if (current) {
      again.set(host, force || again.get(host) === true);
      return current;
    }
    if (!force && d.now().getTime() - (lastFail.get(host) ?? -Infinity) < retryMs) return Promise.resolve();
    const run: Promise<void> = attempt(host)
      .catch((e) => {
        lastFail.set(host, d.now().getTime());
        d.log?.(`hubd: wolf message delivery to ${host}: ${(e as Error).message}`);
      })
      .then(() => {
        // In one step with the check: a trigger can not arrive in between and be lost.
        running.delete(host);
        const next = again.get(host);
        again.delete(host);
        return next === undefined ? undefined : deliver(host, { force: next });
      });
    running.set(host, run);
    return run;
  }

  return {
    deliver,
    /** Resolves when the attempts in flight are done (bounded, so a silent machine cannot hold shutdown). */
    async drain(): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<void>((resolve) => (timer = setTimeout(resolve, DRAIN_BOUND_MS)));
      try {
        await Promise.race([Promise.allSettled([...running.values()]), bound]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export type MessageDelivery = ReturnType<typeof createMessageDelivery>;

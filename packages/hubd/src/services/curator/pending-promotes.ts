/**
 * Pending promotes (F9d, decision 0088): the hub's note that an item graduated and its holder machine has not yet taken the promote.
 *
 * The owner's approval never waits for a machine. When it lands, the hub records a marker `{itemId, wolf, host, domain?, graduatedAt}` here and
 * tries to deliver at once; a machine that is offline gets it when it next reports in (`deliver` is called from the link's report/hello hook).
 * Delivery is the `graduation.promote` command: any answer from the wolf (started, already handled, failed) is an ack and clears the marker;
 * an offline, silent, unsupporting or failing machine leaves it for the next try. The wolf keeps its own handled set, so a redelivery
 * (a lost ack, a timeout) never runs the promote twice. A promote that fails never undoes the graduation: the marker is cleared, the wolf logs it.
 *
 * Storage: `<dataDir>/pending-promotes.json`, `{v:1, items:[...]}`, written atomically through one promise chain; small (one entry per
 * graduation whose machine has not answered). A marker expires after 30 days, or at once when its wolf is no longer registered on that machine
 * (it is logged); a machine answering `offline` or `unsupported` is not asked again for `retryMs`, except when it has just come online. Nothing here runs on a request path except the in-memory update; file writes and commands are async.
 */
import { join } from "node:path";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import type { CommandResponse } from "@wolfpack/protocol";

interface PendingPromote {
  itemId: string;
  wolf: string;
  /** The machine (host id) the command goes to. */
  host: string;
  domain?: string;
  graduatedAt: string;
}

export interface PendingPromotes {
  /** Read the file once at startup. */
  load(): Promise<void>;
  /** Note a graduation for its holder machine (idempotent per item and host), persist it, then try to deliver. Never throws. */
  record(m: Omit<PendingPromote, "graduatedAt">): Promise<void>;
  /** Try to deliver every marker of `host`. Cheap when it has none; one attempt at a time per host, and not more often than `retryMs` after a failed one (`force`: the machine just came online, skip that gap). */
  deliver(host: string, opts?: { force?: boolean }): Promise<void>;
  list(): PendingPromote[];
  /** Resolves when every record and delivery already started has finished, and the file writes behind them. Shutdown awaits it so no write lands after the data dir is gone. */
  drain(): Promise<void>;
}

export interface PendingPromotesDeps {
  /** Disk port; the real one by default. */
  text?: TextFilePort;
  dataDir: string;
  now: () => Date;
  run: (host: string, req: { kind: "graduation.promote"; args: { workId: string; wolf: string } }) => Promise<{ status: number; body: CommandResponse }>;
  log?: (m: string) => void;
  /** Minimum gap between failed delivery attempts to one host. Default 15 s. */
  retryMs?: number;
  /** The wolves currently registered on `host`. Absent = no check. A marker is dropped only when this list is non-empty and lacks its wolf: an empty list means the machine has not reported its wolves yet (or just reconnected), so the marker stays. */
  wolvesOf?: (host: string) => string[];
  /** How long a marker waits for its machine before it is dropped. Default 30 days. */
  maxAgeMs?: number;
}

const DRAIN_BOUND_MS = 5_000;

export function createPendingPromotes(d: PendingPromotesDeps): PendingPromotes {
  const file = join(d.dataDir, "pending-promotes.json");
  const text = d.text ?? createTextFilePort();
  const retryMs = d.retryMs ?? 15_000;
  const maxAgeMs = d.maxAgeMs ?? 30 * 86_400_000;
  const nowMs = (): number => d.now().getTime();
  let items: PendingPromote[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  const busy = new Set<string>();
  const inflight = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p);
    void p.finally(() => inflight.delete(p)).catch(() => undefined);
    return p;
  };
  const lastFail = new Map<string, number>();
  const persist = (): Promise<void> => {
    const snapshot = JSON.stringify({ v: 1, items });
    const run = chain.then(() => text.writeAtomic(file, snapshot));
    chain = run.catch(() => undefined);
    return run;
  };

  /** Drop the markers of `host` that can no longer be delivered: too old, or the wolf is gone from that machine. */
  async function expire(host: string): Promise<void> {
    const gone = items.filter((i) => {
      if (i.host !== host) return false;
      const age = nowMs() - Date.parse(i.graduatedAt);
      if (Number.isFinite(age) && age > maxAgeMs) {
        d.log?.(`hubd: dropped pending promote ${i.itemId} for ${host}: older than ${Math.round(maxAgeMs / 86_400_000)} days`);
        return true;
      }
      const here = d.wolvesOf?.(i.host) ?? [];
      if (here.length > 0 && !here.includes(i.wolf)) {
        d.log?.(`hubd: dropped pending promote ${i.itemId} for ${host}: wolf ${i.wolf} is no longer registered there`);
        return true;
      }
      return false;
    });
    if (!gone.length) return;
    items = items.filter((i) => !gone.includes(i));
    await persist().catch((e) => d.log?.(`hubd: could not persist pending promotes: ${(e as Error).message}`));
  }

  async function deliver(host: string, opts?: { force?: boolean }): Promise<void> {
    if (busy.has(host) || !items.some((i) => i.host === host)) return;
    busy.add(host); // before any await: two callers in one tick must not both pass the check above
    try {
      await expire(host);
      if (!items.some((i) => i.host === host)) return;
      if (!opts?.force && nowMs() - (lastFail.get(host) ?? 0) < retryMs) return;
      for (const m of items.filter((i) => i.host === host)) {
        let out: Awaited<ReturnType<PendingPromotesDeps["run"]>>;
        try {
          out = await d.run(host, { kind: "graduation.promote", args: { workId: m.itemId, wolf: m.wolf } });
        } catch (e) {
          d.log?.(`hubd: pending promote ${m.itemId} for ${host}: ${(e as Error).message}`);
          lastFail.set(host, nowMs());
          return;
        }
        if (!out.body.ok) {
          // Any refusal (offline, not yet advertising, a timeout, a wolf that could not take it) waits `retryMs`, so a stream of report frames sends one command.
          lastFail.set(host, nowMs());
          return; // keep the marker for the next try
        }
        const status = (out.body.data as { status?: string } | undefined)?.status;
        if (status === "failed") d.log?.(`hubd: promote for ${m.itemId} on ${host} failed on the machine; the graduation stands`);
        items = items.filter((i) => !(i.itemId === m.itemId && i.host === m.host));
        await persist().catch((e) => d.log?.(`hubd: could not persist pending promotes: ${(e as Error).message}`));
      }
      lastFail.delete(host);
    } finally {
      busy.delete(host);
    }
  }

  return {
    async load() {
      try {
        const raw = JSON.parse((await text.read(file)) as string) as { items?: unknown };
        items = Array.isArray(raw.items)
          ? (raw.items as PendingPromote[]).filter((i) => i && typeof i.itemId === "string" && typeof i.host === "string" && typeof i.wolf === "string")
          : [];
      } catch {
        items = [];
      }
    },
    record: (m) => track(recordOne(m)),
    deliver: (host, opts) => track(deliver(host, opts).catch((e) => d.log?.(`hubd: pending promote delivery to ${host}: ${(e as Error).message}`))),
    list: () => items.map((i) => ({ ...i })),
    async drain() {
      // Loop until nothing is in flight and no later persist replaced the chain; bounded so a machine command that never answers cannot hold shutdown past the watchdog.
      const settle = async (): Promise<void> => {
        for (;;) {
          while (inflight.size > 0) await Promise.allSettled([...inflight]);
          const seen = chain;
          await seen;
          if (inflight.size === 0 && chain === seen) return;
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          d.log?.(`hubd: pending promotes drain gave up after ${DRAIN_BOUND_MS} ms; ${inflight.size} still in flight`);
          resolve();
        }, DRAIN_BOUND_MS);
      });
      try {
        await Promise.race([settle(), bound]);
      } finally {
        clearTimeout(timer);
      }
    },
  };

  async function recordOne(m: Omit<PendingPromote, "graduatedAt">): Promise<void> {
    try {
      if (!items.some((i) => i.itemId === m.itemId && i.host === m.host)) {
        items.push({ ...m, graduatedAt: d.now().toISOString() });
        await persist();
      }
      await deliver(m.host, { force: true });
    } catch (e) {
      d.log?.(`hubd: could not record pending promote for ${m.itemId}: ${(e as Error).message}`);
    }
  }
}

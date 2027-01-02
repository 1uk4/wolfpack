import { needsYouText, type NeedsYouItem, type PushPayload } from "@wolfpack/protocol";
import type { PushState, PushStore, PushSub } from "./store.js";
import { createPushSender, isAllowedEndpoint, MAX_PLAINTEXT, type PushTransport } from "./webpush.js";

const DEBOUNCE_MS = 3_000;
const MIN_GAP_MS = 10_000;
const SWEEP_MS = 5 * 60_000;
const ACTIVE_MS = 40_000;
const HOLD_MS = 15 * 60_000;
const FORGET_MS = 10 * 60_000;
const MAX_AGE_MS = 24 * 60 * 60_000;
const READ_MARK_MS = 60 * 60_000;
const SNAPSHOT_MS = 5_000;
const CLOCK_SLACK_MS = 5 * 60_000;
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000];
const TITLE_MAX = 200;

export interface PushNotifierDeps {
  store: PushStore;
  read: (hideMessageText: boolean, since: number) => Promise<{ items: NeedsYouItem[]; stale: string[] }>;
  devices: () => Map<string, { owner: boolean }>;
  transport: PushTransport;
  now: () => number;
  log: (message: string) => void;
}

interface Snapshot {
  items: NeedsYouItem[];
  stale: Set<string>;
  at: number;
}

const wolfOf = (key: string): string | undefined => (key.startsWith("card:") ? key.split(":")[1] : undefined);
const silent = (item: NeedsYouItem, stale: Set<string>) => item.kind === "card" && stale.has(item.wolf ?? "");

function markSent(state: PushState, tokenId: string, items: readonly { key: string }[]): void {
  for (const { key } of items) {
    const seen = state.seen[key];
    if (seen && !seen.sent.includes(tokenId)) seen.sent.push(tokenId);
  }
}

function absorb(state: PushState, items: NeedsYouItem[], stale: Set<string>): void {
  for (const sub of state.subs) {
    const pending = sub.pending;
    if (!pending) continue;
    const unread = pending === "all" ? items : items.filter((i) => i.kind === "card" && pending.includes(i.wolf ?? ""));
    const until = Date.parse(sub.since) + CLOCK_SLACK_MS;
    markSent(
      state,
      sub.tokenId,
      unread.filter((i) => !(Date.parse(i.raisedAt) > until)),
    );
    const left = pending === "all" ? [...stale] : pending.filter((w) => stale.has(w));
    if (left.length) sub.pending = left;
    else delete sub.pending;
  }
}

export function createPushNotifier(d: PushNotifierDeps) {
  const send = createPushSender(d.transport, d.now);
  const beats = new Map<string, number>();
  const retries = new Map<
    string,
    {
      key: string;
      endpoint: string;
      count: number;
      at: number;
      had: Set<string>;
    }
  >();
  const rereads = new Map<boolean, { at: number; view: Promise<Snapshot> }>();
  const jobs = new Map<string, Promise<void>>();
  const owedWhileBusy = new Set<string>();
  const stopping = new AbortController();
  let sweep: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  let timerAt = 0;
  let lastRead = -Infinity;
  let changedAt = -Infinity;
  let running: Promise<void> | undefined;
  let again: number | undefined;

  const subscribed = () => d.store.state().subs.length > 0;
  // The error may quote an endpoint or a file's content, so it is not logged.
  const failed = () => d.log("hubd: push check failed; the next sweep tries again");
  const snapshot = async (hideMessageText: boolean): Promise<Snapshot> => {
    const got = await d.read(hideMessageText, changedAt);
    return { items: got.items, stale: new Set(got.stale), at: d.now() };
  };

  function reread(hide: boolean): Promise<Snapshot> {
    const last = rereads.get(hide);
    if (last && d.now() - last.at <= SNAPSHOT_MS) return last.view;
    const next = { at: Infinity, view: snapshot(hide) };
    rereads.set(hide, next);
    next.view.then(
      (view) => void (next.at = view.at),
      () => void rereads.delete(hide),
    );
    return next.view;
  }

  function schedule(at: number): void {
    if (stopping.signal.aborted || !subscribed()) return;
    if (running) {
      again = Math.min(again ?? at, at);
      return;
    }
    const due = Math.max(at, lastRead + MIN_GAP_MS);
    if (timer && timerAt <= due) return;
    clearTimeout(timer);
    timerAt = due;
    timer = setTimeout(
      () => {
        timer = undefined;
        running = run()
          .catch(failed)
          .finally(() => {
            running = undefined;
            const next = again;
            again = undefined;
            if (next !== undefined) schedule(next);
          });
      },
      Math.max(0, due - d.now()),
    );
    timer.unref();
  }

  async function release(items: NeedsYouItem[]): Promise<NeedsYouItem[]> {
    const now = d.now();
    let beat = 0;
    for (const [tokenId, end] of beats) {
      if (end <= now) beats.delete(tokenId);
      else beat = Math.max(beat, end);
    }
    if (!beat || !items.length) return items;
    await d.store.update((s) => {
      for (const { key } of items) {
        const seen = s.seen[key];
        if (seen) seen.heldAt ??= new Date(now).toISOString();
      }
    }, true);
    const { seen } = d.store.state();
    return items.filter((i) => {
      const cap = Date.parse(seen[i.key]?.heldAt ?? "") + HOLD_MS;
      if (!(cap > now)) return true;
      schedule(Math.min(beat, cap));
      return false;
    });
  }

  function track(state: PushState, items: NeedsYouItem[], stale: Set<string>): void {
    const now = d.now();
    const iso = new Date(now).toISOString();
    const present = new Set(items.map((i) => i.key));
    for (const [key, seen] of Object.entries(state.seen)) {
      if (present.has(key) || stale.has(wolfOf(key) ?? "")) delete seen.goneAt;
      else if (!seen.goneAt) seen.goneAt = iso;
      else if (now - Date.parse(seen.goneAt) >= FORGET_MS) delete state.seen[key];
    }
    for (const item of items) {
      if (state.seen[item.key]) continue;
      // What appears while its source is being read is new, whatever the wolf's clock says. Only after a day unread is its time consulted.
      const watched = (item.kind === "card" ? state.staleSince?.[item.wolf ?? ""] : undefined) ?? state.readAt;
      const old = !(now - Date.parse(watched ?? "") <= MAX_AGE_MS) && now - Date.parse(item.raisedAt) > MAX_AGE_MS;
      state.seen[item.key] = {
        firstSeenAt: iso,
        sent: [],
        ...(old ? { old } : {}),
      };
    }
    state.staleSince = Object.fromEntries([...stale].map((w) => [w, state.staleSince?.[w] ?? iso]));
    if (!(now - Date.parse(state.readAt ?? "") < READ_MARK_MS)) state.readAt = iso;
  }

  function owed(sub: PushSub, { items, stale }: Snapshot): NeedsYouItem[] {
    const { seen } = d.store.state();
    return items.filter((i) => {
      const s = seen[i.key];
      // A silent wolf's card comes from a cache and may already be answered.
      return !!s && !s.old && !s.sent.includes(sub.tokenId) && i.card?.meta?.["row"] !== "tool-ask" && !silent(i, stale);
    });
  }

  async function deliver(tokenId: string, endpoint: string, items: NeedsYouItem[], view: Snapshot, hide: boolean): Promise<void> {
    const sent: { key: string }[] = [];
    let outcome: { ok: string } | { error: string } | undefined;
    const save = () =>
      d.store.update((s) => {
        markSent(s, tokenId, sent);
        const sub = s.subs.find((x) => x.tokenId === tokenId && x.endpoint === endpoint);
        if (!sub || !outcome) return;
        if ("error" in outcome) sub.lastError = outcome.error;
        else {
          sub.lastOkAt = outcome.ok;
          delete sub.lastError;
        }
      }, true);
    try {
      const keys = await d.store.keys();
      for (const { key } of items) {
        if (stopping.signal.aborted) break;
        if (d.now() - view.at > SNAPSHOT_MS) view = await reread(hide);
        const item = view.items.find((i) => i.key === key);
        if (!item || silent(item, view.stale) || !(await release([item])).length) continue;
        if (stopping.signal.aborted) break;
        const sub = d.store.state().subs.find((s) => s.tokenId === tokenId);
        if (!sub) break;
        if (!d.devices().has(tokenId) || !isAllowedEndpoint(sub.endpoint)) {
          await d.store.remove(tokenId);
          break;
        }
        if (sub.endpoint !== endpoint) break;
        const text = needsYouText(item);
        const message: PushPayload = {
          v: 1,
          title: text.title.slice(0, TITLE_MAX).replace(/[\uD800-\uDBFF]$/, ""),
          body: text.body,
          tag: key,
        };
        const payload = Buffer.from(JSON.stringify(message));
        // The console finds the item by the whole key, so a key that does not fit is not pushed at all.
        if (payload.length > MAX_PLAINTEXT) {
          d.log("hubd: an item's key is too long to push; it shows in the console only");
          sent.push({ key });
          continue;
        }
        let status: number | undefined;
        try {
          status = await send(sub, { topic: key, payload }, keys, stopping.signal);
        } catch {
          if (stopping.signal.aborted) break;
        }
        if (status !== undefined && status >= 200 && status < 300) {
          const waiting = retries.get(tokenId);
          if (retries.delete(tokenId) && waiting?.key !== key) schedule(d.now());
          sent.push({ key });
          outcome = { ok: new Date(d.now()).toISOString() };
          await save();
          continue;
        }
        if (status === 404 || status === 410) {
          await d.store.remove(tokenId, endpoint);
          break;
        }
        outcome = {
          error: status === undefined ? "could not reach the push service" : `the push service answered ${status}`,
        };
        const transient = status === undefined || status === 408 || status === 429 || status >= 500;
        // A replaced subscription has not had a refusal, so it is still owed the item.
        const refused = () => {
          if (d.store.state().subs.some((s) => s.tokenId === tokenId && s.endpoint === endpoint)) sent.push({ key });
        };
        const retry = retries.get(tokenId);
        const had = new Set(view.items.map((i) => i.key));
        if (retry && retry.key !== key && retry.at > d.now()) {
          if (!transient) refused();
          retry.had = had;
          schedule(retry.at);
          break;
        }
        const count = retry?.key === key ? retry.count : 0;
        const delay = transient ? RETRY_MS[count] : undefined;
        if (delay !== undefined) {
          retries.set(tokenId, {
            key,
            endpoint,
            count: count + 1,
            at: d.now() + delay,
            had,
          });
          schedule(d.now() + delay);
          break;
        }
        retries.delete(tokenId);
        refused();
        if (transient) {
          schedule(d.now());
          break;
        }
      }
    } finally {
      await save();
      if (d.store.state().subs.some((s) => s.tokenId === tokenId && s.endpoint !== endpoint)) schedule(d.now());
    }
  }

  async function run(): Promise<void> {
    const live = d.devices();
    for (const s of d.store.state().subs) if (!live.has(s.tokenId)) await d.store.remove(s.tokenId);
    if (!subscribed() || stopping.signal.aborted) return;
    lastRead = d.now();
    const full = await snapshot(false);
    if (stopping.signal.aborted) return;
    await d.store.update((s) => {
      track(s, full.items, full.stale);
      absorb(s, full.items, full.stale);
    }, true);
    let redacted: Snapshot | undefined;
    for (const sub of d.store.state().subs) {
      const hide = live.get(sub.tokenId)?.owner !== true;
      const view = hide ? (redacted ??= await snapshot(true)) : full;
      if (stopping.signal.aborted) return;
      let items = owed(sub, view);
      if (jobs.has(sub.tokenId)) {
        if (items.length) owedWhileBusy.add(sub.tokenId);
        continue;
      }
      const retry = retries.get(sub.tokenId);
      const first = items.find((i) => i.key === retry?.key);
      if (!retry || !first || retry.endpoint !== sub.endpoint) retries.delete(sub.tokenId);
      else if (retry.at > d.now()) {
        schedule(retry.at);
        items = items.filter((i) => !retry.had.has(i.key));
      } else items = [first, ...items.filter((i) => i !== first)];
      items = await release(items);
      if (!items.length || stopping.signal.aborted) continue;
      jobs.set(
        sub.tokenId,
        deliver(sub.tokenId, sub.endpoint, items, view, hide)
          .catch(failed)
          .finally(() => {
            jobs.delete(sub.tokenId);
            if (owedWhileBusy.delete(sub.tokenId)) schedule(d.now());
          }),
      );
    }
  }

  return {
    changed(): void {
      changedAt = d.now();
      schedule(changedAt + DEBOUNCE_MS);
    },
    async subscribe(tokenId: string, sub: { endpoint: string; p256dh: string; auth: string }): Promise<boolean> {
      const known = d.store.state().subs.some((s) => s.tokenId === tokenId);
      const got = known ? undefined : await snapshot(false).catch(() => undefined);
      const stored = await d.store.subscribe(tokenId, sub, d.now(), (state, added) => {
        if (!got) {
          added.pending = "all";
          return;
        }
        track(state, got.items, got.stale);
        markSent(state, tokenId, got.items);
        if (got.stale.size) added.pending = [...got.stale];
      });
      if (stored && !got) schedule(d.now() + DEBOUNCE_MS);
      return stored;
    },
    active(tokenId: string): void {
      beats.set(tokenId, d.now() + ACTIVE_MS);
    },
    start(): void {
      sweep = setInterval(() => schedule(d.now()), SWEEP_MS);
      sweep.unref();
      schedule(d.now() + DEBOUNCE_MS);
    },
    async stop(): Promise<void> {
      stopping.abort();
      clearInterval(sweep);
      clearTimeout(timer);
      await Promise.allSettled([running]);
      await Promise.allSettled(jobs.values());
      await d.store.flush();
    },
  };
}

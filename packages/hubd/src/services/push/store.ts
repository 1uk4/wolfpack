import type { PushFiles } from "../../ports/push-files.js";
import { HubError } from "../../server/errors.js";
import { generateVapidKeys, type VapidKeys } from "./webpush.js";

const MAX_SUBSCRIPTIONS = 64;

export interface PushSub {
  tokenId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  since: string;
  lastOkAt?: string;
  lastError?: string;
  /** What was waiting at subscribe time and could not be read then: everything, or these wolves' cards. */
  pending?: "all" | string[];
}
interface SeenItem {
  firstSeenAt: string;
  goneAt?: string;
  heldAt?: string;
  old?: boolean;
  sent: string[];
}
export interface PushState {
  subs: PushSub[];
  seen: Record<string, SeenItem>;
  readAt?: string;
  staleSince?: Record<string, string>;
}

const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function parseState(value: unknown): PushState | undefined {
  const v = value as (Partial<PushState> & { v?: unknown }) | null;
  if (!v || v.v !== 1 || !Array.isArray(v.subs) || typeof v.seen !== "object" || !v.seen) return undefined;
  const subs = v.subs.filter((s) => s && [s.tokenId, s.endpoint, s.p256dh, s.auth, s.since].every(isString));
  const seen = Object.entries(v.seen).filter(([, s]) => s && isString(s.firstSeenAt) && Array.isArray(s.sent));
  return {
    subs: subs.slice(0, MAX_SUBSCRIPTIONS).map((s) => {
      const ok = s.pending === undefined || s.pending === "all" || (Array.isArray(s.pending) && s.pending.every(isString));
      return ok ? s : { ...s, pending: "all" as const };
    }),
    seen: Object.fromEntries(seen),
    readAt: v.readAt,
    staleSince: v.staleSince,
  };
}

function parseKeys(value: unknown): VapidKeys | undefined {
  const v = value as (Partial<VapidKeys> & { v?: unknown }) | null;
  if (v?.v !== 1 || !isString(v.publicKey) || !isString(v.topicSecret) || !isString(v.privateJwk?.d)) return undefined;
  return {
    publicKey: v.publicKey,
    privateJwk: v.privateJwk!,
    topicSecret: v.topicSecret,
  };
}

export async function createPushStore(files: PushFiles, log: (m: string) => void) {
  /** Set when a file may hold something this run cannot use: nothing is written or sent until a restart. */
  let off = false;
  const disable = (name: string, why: string) => {
    off = true;
    log(`hubd: push/${name} ${why}; push is off until restart`);
  };
  /** A corrupt file is kept under another name, so starting empty destroys nothing. */
  async function load<T>(name: string, parse: (value: unknown) => T | undefined): Promise<T | undefined> {
    let text: string | undefined;
    try {
      text = await files.read(name);
    } catch {
      return void disable(name, "cannot be read");
    }
    if (text === undefined) return undefined;
    const value = json(text);
    const version = (value as { v?: unknown } | null)?.v;
    if (typeof version === "number" && version > 1) return void disable(name, "is from a newer version");
    const parsed = parse(value);
    if (parsed) return parsed;
    try {
      await files.setAside(name);
      log(`hubd: push/${name} is corrupt; kept aside, starting empty`);
    } catch {
      disable(name, "is corrupt and cannot be moved aside");
    }
    return undefined;
  }
  const loaded = await load("state.json", parseState);
  await load("vapid.json", parseKeys);
  let state: PushState = (!off && loaded) || { subs: [], seen: {} };
  const usable = () => {
    if (off) throw new HubError("not_configured", "push is off: the hub could not use its push files; see the hub log");
  };

  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(step: () => Promise<T>): Promise<T> => {
    const next = chain.catch(() => undefined).then(step);
    chain = next;
    return next;
  };
  /** Change, save, then adopt. `keep`: adopt even when the save fails (a message that was sent must not go out again). */
  const update = <T>(change: (draft: PushState) => T, keep = false): Promise<T> =>
    serial(async () => {
      usable();
      const draft = structuredClone(state);
      const result = change(draft);
      const text = JSON.stringify({ v: 1, ...draft });
      if (text === JSON.stringify({ v: 1, ...state })) return result;
      try {
        await files.write("state.json", text);
      } catch (e) {
        if (!keep) throw e;
        log("hubd: could not save the push state");
      }
      state = draft;
      return result;
    });

  let vapid: Promise<VapidKeys> | undefined;
  async function loadKeys(): Promise<VapidKeys> {
    usable();
    const text = await files.read("vapid.json");
    if (text !== undefined) {
      const keys = parseKeys(json(text));
      if (!keys) throw new Error("the push key file changed while the hub ran");
      return keys;
    }
    const made = generateVapidKeys();
    await files.write("vapid.json", JSON.stringify({ v: 1, ...made }));
    // A subscription is bound to the key it was made with.
    await update((d) => void (d.subs = []), true);
    return made;
  }

  return {
    state: (): Readonly<PushState> => state,
    update,
    keys(): Promise<VapidKeys> {
      vapid ??= loadKeys().catch((e) => {
        vapid = undefined;
        throw e;
      });
      return vapid;
    },
    subscribe(
      tokenId: string,
      sub: { endpoint: string; p256dh: string; auth: string },
      now: number,
      added?: (draft: PushState, sub: PushSub) => void,
    ): Promise<boolean> {
      return update((d) => {
        const mine = d.subs.find((s) => s.tokenId === tokenId);
        if (mine && mine.endpoint === sub.endpoint && mine.p256dh === sub.p256dh && mine.auth === sub.auth) return true;
        const others = d.subs.filter((s) => s.tokenId !== tokenId && s.endpoint !== sub.endpoint);
        if (others.length >= MAX_SUBSCRIPTIONS) return false;
        const next: PushSub = {
          tokenId,
          ...sub,
          since: mine?.since ?? new Date(now).toISOString(),
          ...(mine?.pending ? { pending: mine.pending } : {}),
        };
        d.subs = [...others, next];
        if (!mine) added?.(d, next);
        return true;
      });
    },
    remove(tokenId: string, endpoint?: string): Promise<void> {
      return update((d) => void (d.subs = d.subs.filter((s) => s.tokenId !== tokenId || (endpoint !== undefined && s.endpoint !== endpoint))));
    },
    flush: (): Promise<unknown> => chain.catch(() => undefined),
  };
}
export type PushStore = Awaited<ReturnType<typeof createPushStore>>;

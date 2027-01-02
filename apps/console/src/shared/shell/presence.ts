// Console presence (F17-5): tells the hub this browser is open and in view, so the pack can show a console online.
// A send at start, on focus and on becoming visible (debounced into one), and a heartbeat every 30 s while visible. The hub keeps a console row
// for 45 s (PRESENCE_CONSOLE_TTL_MS in packages/protocol; the F17a spec assumed 120 s), so a 60 s beat would show the console offline for part of
// every minute. A hidden tab sends nothing. Framework-free: the clock, the timers and the document come in as `env`.

export interface PresenceEnv {
  now(): number;
  visible(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Listens to a window/document event; returns the unsubscribe. */
  on(type: "focus" | "visibilitychange", fn: () => void): () => void;
}

export interface PresenceStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const HEARTBEAT_MS = 30_000;
export const DEBOUNCE_MS = 250;
const STORAGE_KEY = "wolfpack.console-id";

/** crypto.randomUUID(); where it is missing (an insecure origin, an old browser) a UUID-shaped id from getRandomValues, else Math.random. */
export function randomUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A stable id for this browser: made once and kept in storage. The hub's rule is 1-64 of letters, digits, dot, underscore, dash. */
export function consoleId(storage: PresenceStorage, uuid: () => string = randomUuid): string {
  const saved = storage.get(STORAGE_KEY);
  if (saved && /^[A-Za-z0-9._-]{1,64}$/.test(saved)) return saved;
  const id = `console-${uuid()}`;
  storage.set(STORAGE_KEY, id);
  return id;
}

export interface PresenceBody {
  machine: string;
  version?: string;
  uptimeS?: number;
}

/** Starts the beat. Returns the stop function. A failed send is ignored: the next beat tries again. */
export function startPresence(o: {
  env: PresenceEnv;
  id: string;
  machine: string;
  version?: string;
  send: (id: string, body: PresenceBody) => Promise<unknown>;
}): () => void {
  const { env } = o;
  const started = env.now();
  let beat: unknown = null;
  let soon: unknown = null;
  let stopped = false;

  const send = () => {
    if (stopped || !env.visible()) return;
    const body: PresenceBody = { machine: o.machine, ...(o.version ? { version: o.version } : {}), uptimeS: Math.floor((env.now() - started) / 1000) };
    try {
      void o.send(o.id, body).catch(() => undefined);
    } catch {
      /* a send that throws at once is a failed send like any other */
    }
  };
  const arm = () => {
    if (beat !== null) env.clearTimer(beat);
    beat = null;
    if (stopped || !env.visible()) return;
    beat = env.setTimer(() => {
      send();
      arm();
    }, HEARTBEAT_MS);
  };
  const changed = () => {
    if (soon !== null) env.clearTimer(soon);
    soon = env.setTimer(() => {
      soon = null;
      send();
      arm();
    }, DEBOUNCE_MS);
    if (!env.visible()) arm();
  };
  const off = [env.on("focus", changed), env.on("visibilitychange", changed)];
  changed();
  return () => {
    stopped = true;
    for (const f of off) f();
    if (beat !== null) env.clearTimer(beat);
    if (soon !== null) env.clearTimer(soon);
  };
}

/** The real thing: the browser's clock, timers, document and localStorage. */
export function browserPresenceEnv(): PresenceEnv {
  return {
    now: () => Date.now(),
    visible: () => document.visibilityState !== "hidden",
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    on: (type, fn) => {
      const target: EventTarget = type === "focus" ? window : document;
      target.addEventListener(type, fn);
      return () => target.removeEventListener(type, fn);
    },
  };
}

export function browserPresenceStorage(): PresenceStorage {
  return {
    get: (k) => {
      try {
        return window.localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        window.localStorage.setItem(k, v);
      } catch {
        /* private mode: the id lasts this page only */
      }
    },
  };
}

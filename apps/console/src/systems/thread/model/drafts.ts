// Unsent composer drafts, one entry per thread in a single hub pref (the hub caps a key at 32 KB).
// Writes are debounced and flushed on unmount. The store never throws: a pref that fails to read or write costs the draft, not the composer.

export const DRAFTS_CAP_BYTES = 32 * 1024;

/** A pref the store reads and writes whole. */
export interface DraftPort {
  read(): Promise<unknown>;
  write(value: unknown): Promise<void>;
}

interface Entry {
  t: string;
  at: number;
}
type DraftMap = Record<string, Entry>;

export interface DraftOptions {
  debounceMs?: number;
  now?: () => number;
}

export interface Drafts {
  /** The saved text of a thread, or "" (also when the pref cannot be read). */
  load(key: string): Promise<string>;
  /** Records the text now; the pref is written after the debounce. Empty text removes the draft. */
  set(key: string, text: string): void;
  /** Writes whatever is pending at once. Resolves, never rejects. */
  flush(): Promise<void>;
}

function mapOf(raw: unknown): DraftMap {
  const out: DraftMap = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [k, v] of Object.entries(raw)) {
    const e = v as Partial<Entry> | null;
    if (e && typeof e.t === "string" && typeof e.at === "number") out[k] = { t: e.t, at: e.at };
  }
  return out;
}

/** Drops the oldest drafts until the serialised map fits the cap. The newest stays even when it alone is over. */
function evict(map: DraftMap): DraftMap {
  const keys = Object.keys(map).sort((a, b) => map[a]!.at - map[b]!.at);
  const next = { ...map };
  while (keys.length > 1 && JSON.stringify(next).length > DRAFTS_CAP_BYTES) delete next[keys.shift()!];
  return next;
}

export function createDrafts(port: DraftPort, options: DraftOptions = {}): Drafts {
  const debounceMs = options.debounceMs ?? 300;
  const now = options.now ?? Date.now;
  const pending = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const readMap = async (): Promise<DraftMap> => {
    try {
      return mapOf(await port.read());
    } catch {
      return {};
    }
  };

  const writePending = async (): Promise<void> => {
    if (pending.size === 0) return;
    const batch = [...pending];
    pending.clear();
    const map = await readMap();
    for (const [key, text] of batch) {
      if (text === "") delete map[key];
      else map[key] = { t: text, at: now() };
    }
    try {
      await port.write(evict(map));
    } catch {
      /* the draft stays in memory for this page only */
    }
  };

  const flush = (): Promise<void> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    chain = chain.then(writePending, writePending);
    return chain;
  };

  return {
    async load(key) {
      if (pending.has(key)) return pending.get(key)!;
      return (await readMap())[key]?.t ?? "";
    },
    set(key, text) {
      pending.set(key, text);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void flush(), debounceMs);
    },
    flush,
  };
}

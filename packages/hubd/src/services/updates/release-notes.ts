// Release notes for GET /v1/updates/notes. The hub asks GitHub for a release body, with a timeout and an in-memory cache, and never blocks:
// the call is async, one request per tag at a time. No release or no body is "none"; every failure is a plain `null`.
// Notes of a release do not change, so a hit lives a day; a miss is remembered for ten minutes; a rate-limit answer pauses all calls for fifteen.
import { RELEASE_REPO } from "@wolfpack/client/runtime";

export interface ReleaseNotes {
  body: string;
  url: string;
}

const HIT_TTL_MS = 24 * 3_600_000;
const MISS_TTL_MS = 10 * 60_000;
const PAUSE_MS = 15 * 60_000;
const MAX_ENTRIES = 200;
const MAX_BODY = 100_000;
/** The raw answer is read up to this many bytes; a longer one is a miss (a release body is far smaller). */
const MAX_RAW = 512_000;

export interface ReleaseNotesOptions {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export function createReleaseNotes(o: ReleaseNotesOptions = {}): { get(tag: string): Promise<ReleaseNotes | "none" | null> } {
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 8_000;
  const hits = new Map<string, { notes: ReleaseNotes; at: number }>();
  const misses = new Map<string, { result: "none" | null; at: number }>();
  const inflight = new Map<string, Promise<ReleaseNotes | "none" | null>>();
  let pausedUntil = 0;

  const miss = <T extends "none" | null>(tag: string, result: T): T => {
    if (misses.size >= MAX_ENTRIES) misses.delete(misses.keys().next().value as string);
    misses.set(tag, { result, at: now() });
    return result;
  };

  const load = async (tag: string): Promise<ReleaseNotes | "none" | null> => {
    try {
      const res = await doFetch(`https://api.github.com/repos/${RELEASE_REPO}/releases/tags/${encodeURIComponent(tag)}`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "wolfpack-hubd" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 403 || res.status === 429) {
        pausedUntil = now() + PAUSE_MS;
        return null;
      }
      if (!res.ok) return miss(tag, res.status === 404 ? "none" : null);
      if (Number(res.headers.get("content-length")) > MAX_RAW) return miss(tag, null);
      const text = await res.text();
      if (text.length > MAX_RAW) return miss(tag, null);
      const j = JSON.parse(text) as { body?: unknown; html_url?: unknown };
      const body = typeof j.body === "string" ? j.body.trim().slice(0, MAX_BODY) : "";
      if (!body) return miss(tag, "none");
      const url =
        typeof j.html_url === "string" && j.html_url.startsWith("https://github.com/") ? j.html_url : `https://github.com/${RELEASE_REPO}/releases/tag/${tag}`;
      const notes = { body, url };
      if (hits.size >= MAX_ENTRIES) hits.delete(hits.keys().next().value as string);
      hits.set(tag, { notes, at: now() });
      return notes;
    } catch {
      return null; // no answer, timeout or unreadable body: tried again on the next ask
    }
  };

  return {
    get(tag) {
      const hit = hits.get(tag);
      if (hit && now() - hit.at < HIT_TTL_MS) return Promise.resolve(hit.notes);
      const missed = misses.get(tag);
      if (missed && now() - missed.at < MISS_TTL_MS) return Promise.resolve(missed.result);
      if (now() < pausedUntil) return Promise.resolve(null);
      let p = inflight.get(tag);
      if (!p) {
        p = load(tag).finally(() => inflight.delete(tag));
        inflight.set(tag, p);
      }
      return p;
    },
  };
}

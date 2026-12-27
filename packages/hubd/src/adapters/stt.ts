/**
 * Speech-to-text token mint (work-wolfpack-hFF3UeH, decision 0092). The Deepgram key lives in the machine key file (WOLFPACK_KEY_FILE, the
 * Pack's Keys) or the hub's own environment; the browser never holds it. Each mint asks Deepgram for a short-lived access token.
 * The key read is async and cached for a few seconds (off the event loop); the vendor call has a timeout. Concurrent calls share one
 * mint, and a minted token is reused for half its TTL.
 */
import { readFile, stat } from "node:fs/promises";
import { isUseOn, offMessage } from "@wolfpack/client/runtime";
import { readKeyUses } from "@wolfpack/client/node";
import { HubError } from "../server/errors.js";

const KEY_NAME = "DEEPGRAM_API_KEY";
const KEY_CACHE_MS = 5_000;
const GRANT_URL = "https://api.deepgram.com/v1/auth/grant";
const GRANT_TTL_SECONDS = 300;
const GRANT_TIMEOUT_MS = 8_000;
/** A minted token is reused until about half its TTL has passed. */
const TOKEN_REUSE_MS = (GRANT_TTL_SECONDS * 1000) / 2;

export interface SttOptions {
  /** The machine key file; default `WOLFPACK_KEY_FILE` from the environment. */
  keyFile?: string;
  /** The pack-wide "Use for" ticks file (hub: `<dataDir>/keys.uses.json`); default `WOLFPACK_KEY_USES_FILE`. Read on every mint, so a change applies live. */
  usesFile?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** Receives key-free warnings; default console.warn. */
  warn?: (message: string) => void;
}

export interface Stt {
  /** `{ token }`, or throws HubError `not_configured` (no key) / `engine_error` (the vendor failed). */
  mint(): Promise<{ token: string }>;
}

/** Any printable ASCII except whitespace and control characters: the key is sent in a header, so nothing else matters. */
const validKeyChars = (v: string): boolean => /^[\x21-\x7e]+$/.test(v);

export function createStt(o: SttOptions = {}): Stt {
  const env = o.env ?? process.env;
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const warn = o.warn ?? ((m: string) => console.warn(`[stt] ${m}`));
  /** Only a found key is cached: a key added a moment ago must work on the next call. */
  let cachedKey: { at: number; key: string } | undefined;
  let minted: { at: number; token: string } | undefined;
  let inflight: Promise<{ token: string }> | undefined;

  async function readKey(): Promise<string | undefined> {
    const file = o.keyFile ?? env.WOLFPACK_KEY_FILE?.trim();
    if (file) {
      try {
        // World-readable or world-writable is refused. Group-readable is fine: on the host the file is 0640 and workerd reads it through the workerd-keys group.
        if (((await stat(file)).mode & 0o007) !== 0) {
          warn("the key file is readable or writable by everyone; ignoring it (chmod 0640 or 0600)");
        } else {
          for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
            if (m && m[1] === KEY_NAME && m[2]) {
              if (validKeyChars(m[2])) return m[2];
              warn(`${KEY_NAME} in the key file has characters a header cannot carry; ignoring it`);
            }
          }
        }
      } catch {
        /* an unreadable or missing key file falls through to the environment */
      }
    }
    if (env.WOLFPACK_IGNORE_ENV_KEYS === "1") return undefined;
    const fromEnv = env[KEY_NAME]?.trim();
    if (!fromEnv) return undefined;
    if (!validKeyChars(fromEnv)) {
      warn(`${KEY_NAME} in the environment has characters a header cannot carry; ignoring it`);
      return undefined;
    }
    return fromEnv;
  }

  async function key(): Promise<string | undefined> {
    if (cachedKey && now() - cachedKey.at < KEY_CACHE_MS) return cachedKey.key;
    const k = await readKey();
    cachedKey = k ? { at: now(), key: k } : undefined;
    return k;
  }

  async function grant(): Promise<{ token: string }> {
    const k = await key();
    if (!k) throw new HubError("not_configured", "no speech-to-text key is set: add the Deepgram key in Pack → Keys");
    let res: Response;
    try {
      res = await doFetch(GRANT_URL, {
        method: "POST",
        headers: { Authorization: `Token ${k}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl_seconds: GRANT_TTL_SECONDS }),
        signal: AbortSignal.timeout(o.timeoutMs ?? GRANT_TIMEOUT_MS),
      });
    } catch {
      throw new HubError("engine_error", "the speech-to-text service did not answer");
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) cachedKey = undefined; // a rotated key recovers on the next call
      throw new HubError("engine_error", `the speech-to-text service refused the token request (${res.status})`);
    }
    const data = (await res.json().catch(() => ({}))) as { access_token?: unknown };
    if (typeof data.access_token !== "string" || !data.access_token) throw new HubError("engine_error", "the speech-to-text service returned no token");
    minted = { at: now(), token: data.access_token };
    return { token: data.access_token };
  }

  return {
    async mint() {
      const usesFile = o.usesFile ?? env.WOLFPACK_KEY_USES_FILE?.trim();
      if (!isUseOn(readKeyUses(usesFile), "deepgram", "dictation")) throw new HubError("use_off", offMessage("deepgram", "dictation"));
      if (minted && now() - minted.at < TOKEN_REUSE_MS) return { token: minted.token };
      inflight ??= grant().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}

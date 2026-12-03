/**
 * Speech-to-text token mint (work-wolfpack-hFF3UeH, decision 0092). The Deepgram key lives in the machine key file (WOLFPACK_KEY_FILE, the
 * Pack's Keys) or the hub's own environment; the browser never holds it. Each call mints a short-lived Deepgram access token.
 * The key read is async and cached for a few seconds (off the event loop); the vendor call has a timeout.
 */
import { readFile, stat } from "node:fs/promises";
import { HubError } from "./errors.js";

const KEY_NAME = "DEEPGRAM_API_KEY";
const KEY_CACHE_MS = 5_000;
const GRANT_URL = "https://api.deepgram.com/v1/auth/grant";
const GRANT_TTL_SECONDS = 300;
const GRANT_TIMEOUT_MS = 8_000;

export interface SttOptions {
  /** The machine key file; default `WOLFPACK_KEY_FILE` from the environment. */
  keyFile?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export interface Stt {
  /** `{ token }`, or throws HubError `not_configured` (no key) / `engine_error` (the vendor failed). */
  mint(): Promise<{ token: string }>;
}

const validKeyChars = (v: string): boolean => /^[\x21-\x7e]+$/.test(v) && !/["'\\$#]/.test(v);

export function createStt(o: SttOptions = {}): Stt {
  const env = o.env ?? process.env;
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  let cached: { at: number; key: string | undefined } | undefined;

  async function readKey(): Promise<string | undefined> {
    const file = o.keyFile ?? env.WOLFPACK_KEY_FILE?.trim();
    if (file) {
      try {
        if (((await stat(file)).mode & 0o002) === 0) {
          for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
            if (m && m[1] === KEY_NAME && m[2] && validKeyChars(m[2])) return m[2];
          }
        }
      } catch {
        /* no key file: the environment answers */
      }
    }
    if (env.WOLFPACK_IGNORE_ENV_KEYS === "1") return undefined;
    return env[KEY_NAME]?.trim() || undefined;
  }

  async function key(): Promise<string | undefined> {
    if (cached && now() - cached.at < KEY_CACHE_MS) return cached.key;
    const k = await readKey();
    cached = { at: now(), key: k };
    return k;
  }

  return {
    async mint() {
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
      if (!res.ok) throw new HubError("engine_error", `the speech-to-text service refused the token request (${res.status})`);
      const data = (await res.json().catch(() => ({}))) as { access_token?: unknown };
      if (typeof data.access_token !== "string" || !data.access_token) throw new HubError("engine_error", "the speech-to-text service returned no token");
      return { token: data.access_token };
    },
  };
}

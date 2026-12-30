import { readdirSync } from "node:fs";
import { join } from "node:path";
import { GatewayError, googleProvider, googleScopesGranted, type SignInStart } from "@wolfpack/gateway";
import {
  parseGoogleUrl,
  type AckConnectionChangeBody,
  type ConnectionChange,
  type GoogleChoice,
  type Permissions,
  type SignInChange,
} from "@wolfpack/protocol";
import type { SealPort } from "../ports/connections.js";
import type { ConnectionRecord, createDenStore } from "./den-store.js";
import { stopOnChangedPermissions } from "./google-renewal.js";
import type { OAuthPort } from "./sign-ins.js";
import { createSignInStore } from "./token-store.js";

const ISSUER = "https://accounts.google.com";
const NAME_MAX = 200;
const NAMES_MAX = 50;

type Change = ConnectionChange | SignInChange;
type Start = Extract<SignInChange, { kind: "sign_in_start" }>;

interface GoogleSignInOptions {
  den: string;
  wolf: string;
  seal: SealPort;
  oauth: OAuthPort;
  now: () => number;
  store: ReturnType<typeof createDenStore>;
  records: () => Map<string, ConnectionRecord>;
}

const refused = (reason: "address_refused" | "bad_seal", message: string): AckConnectionChangeBody => ({ ok: false, reason, message });
const isGoogle = (url: string) => parseGoogleUrl(url) !== undefined;

function names(scopes: readonly string[], secret: string | undefined): string[] {
  return scopes
    .filter((s) => !secret || !s.includes(secret))
    .slice(0, NAMES_MAX)
    .map((s) => s.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, NAME_MAX));
}

function explain({ requested, granted }: Permissions): string {
  const short = (list: string[]) => list.map((s) => s.replace("https://www.googleapis.com/auth/", "")).join(", ") || "nothing";
  const got = granted ? `Granted: ${short(granted)}.` : "Google did not list what it granted.";
  return `Google did not give exactly the permissions asked for. Asked: ${short(requested)}. ${got}`.slice(0, 400);
}

/**
 * What a Google sign-in needs on top of any other: the owner's client, an exact check of the permissions, and no
 * revoke unless one is safe, because Google ends every sign-in of the same account and client together.
 */
export function createGoogleSignIn({ den, wolf, seal, oauth: inner, now, store, records }: GoogleSignInOptions) {
  let mayRevoke = false;
  let starting: { id: string; client: { id: string; secret: string }; choice: GoogleChoice } | undefined;
  /** The attempt holding the client, which lives nowhere else until a sign-in works. */
  let pending: { id: string; attempt: SignInStart["attempt"]; expiresAt?: number } | undefined;
  let permissions: Permissions | undefined;

  function forgetClient(): void {
    if (pending) delete (pending.attempt.session.client as { secret?: string }).secret;
    pending = undefined;
  }

  const oauth: OAuthPort = {
    async startSignIn(options) {
      const url = "service" in options ? options.service?.url : undefined;
      if (url === undefined || !isGoogle(url)) return inner.startSignIn(options);
      if (!starting) throw new GatewayError("refused", "no Google project for this sign-in");
      forgetClient();
      const { timeoutMs, signal } = options;
      const made = await inner.startSignIn({ provider: googleProvider(starting.client, starting.choice), timeoutMs, signal });
      pending = { id: starting.id, attempt: made.attempt };
      return made;
    },

    async finishSignIn(attempt, pasted, options) {
      if (attempt.session.issuer !== ISSUER) return inner.finishSignIn(attempt, pasted, options);
      const secret = attempt.session.client.secret;
      try {
        const check = (granted: string[] | undefined) => googleScopesGranted(attempt.scopes, granted);
        const signedIn = await inner.finishSignIn(attempt, pasted, { ...options, check, revokeRefused: mayRevoke });
        pending = undefined;
        return signedIn;
      } catch (e) {
        if (!(e instanceof GatewayError && e.kind === "wrong_address")) pending = undefined;
        if (!(e instanceof GatewayError && e.kind === "wrong_permissions" && e.permissions)) throw e;
        const { requested, granted } = e.permissions;
        permissions = { requested: names(requested, secret), ...(granted ? { granted: names(granted, secret) } : {}) };
        throw new GatewayError("wrong_permissions", explain(permissions), true);
      }
    },

    // Answering true without a request lets the local sign-out report success.
    revokeToken: async (session, token, hint, limits) => (session.issuer === ISSUER && !mayRevoke ? true : inner.revokeToken(session, token, hint, limits)),
    tokenKeeper: (tokens) => inner.tokenKeeper(stopOnChangedPermissions(tokens, ISSUER)),
  };

  const tokens = createSignInStore(den);

  /** Anything that cannot be read may be one, so it counts. */
  async function holdsGoogleSignIn(): Promise<boolean> {
    try {
      let unreadable = false;
      const held = store.records(() => (unreadable = true));
      if (unreadable || held.some((r) => isGoogle(r.url))) return true;
      let files: string[] = [];
      try {
        files = readdirSync(join(den, "connections", "tokens"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      for (const name of files) if (name.endsWith(".json") && (await tokens.read(name.slice(0, -".json".length)))?.session.issuer === ISSUER) return true;
      return false;
    } catch {
      return true;
    }
  }

  async function isGoogleConnection(id: string): Promise<boolean> {
    const record = records().get(id);
    if (record && isGoogle(record.url)) return true;
    return tokens.read(id).then(
      (held) => held?.session.issuer === ISSUER,
      () => false,
    );
  }

  async function start(change: Start, privateKey: Uint8Array, run: () => Promise<AckConnectionChangeBody | undefined>) {
    const choice = parseGoogleUrl(change.url)!;
    if ([...records().values()].some((r) => r.id !== change.connectionId && isGoogle(r.url)))
      return refused("address_refused", "this wolf already has a Google connection; disconnect it first");
    if (change.client === undefined) return refused("address_refused", "No Google project is saved on the hub");
    let client: { id?: unknown; secret?: unknown };
    try {
      const context = seal.googleClientSealContext({ wolf, changeId: change.changeId, connectionId: change.connectionId, url: change.url });
      client = JSON.parse((await seal.unseal(privateKey, change.client, context)).key) as typeof client;
      if (typeof client?.id !== "string" || !client.id || typeof client.secret !== "string" || !client.secret) throw new Error("shape");
    } catch {
      return refused("bad_seal", "the Google project's details could not be opened; start again");
    }
    starting = { id: change.connectionId, client: { id: client.id, secret: client.secret }, choice };
    try {
      const result = await run();
      if (pending?.id === change.connectionId) {
        if (result?.ok && result.signIn) pending.expiresAt = Date.parse(result.signIn.expiresAt);
        else forgetClient();
      }
      return result;
    } finally {
      starting = undefined;
    }
  }

  return {
    oauth,

    expire(): void {
      if (pending?.expiresAt !== undefined && pending.expiresAt <= now()) forgetClient();
    },

    async answer(change: Change, privateKey: Uint8Array | undefined, run: () => Promise<AckConnectionChangeBody | undefined>) {
      permissions = undefined;
      let quiet = false;
      try {
        if (change.kind === "sign_in_start" && isGoogle(change.url)) return await start(change, privateKey!, run);
        if (change.kind === "sign_in_finish" && isGoogle(change.url)) mayRevoke = change.othersUseGoogle === false && !(await holdsGoogleSignIn());
        if (change.kind === "disconnect" || change.kind === "sign_out") {
          mayRevoke = change.revoke === true;
          quiet = !mayRevoke && (await isGoogleConnection(change.connectionId));
          if (pending?.id === change.connectionId) forgetClient();
        }
        const result = await run();
        if (quiet && result && !result.ok && result.reason === "revoke_failed") return { ok: true as const };
        if (permissions && result && !result.ok) return { ...result, permissions };
        return result;
      } finally {
        mayRevoke = false;
      }
    },
  };
}

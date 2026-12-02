/** Resolve the hub and token for a command once, and build the SDK client. Later commands call `resolveClient(ctx)`. */
import os from "node:os";
import { createV1Client, type V1Api } from "@wolfpack/client";
import type { Ctx } from "./table.js";
import { resolveProfile, defaultHome, type ResolvedProfile } from "./profiles.js";
import { lookupToken, realExec, type TokenDeps, type TokenSource } from "./tokens.js";

export interface ResolveDeps { home: string; tokens: TokenDeps; fetch?: typeof fetch }

export const realDeps = (): ResolveDeps => ({
  home: defaultHome(),
  tokens: { env: process.env, home: os.homedir(), platform: process.platform, exec: realExec },
});

export interface Resolved {
  profile: ResolvedProfile;
  hub: string;
  /** Present for the SDK call only; never print it. */
  token: string | undefined;
  tokenSource: TokenSource | undefined;
}

export function resolveAuth(ctx: Pick<Ctx, "hub" | "profile" | "token">, deps: ResolveDeps = realDeps()): Resolved {
  const profile = resolveProfile(deps.home, { hub: ctx.hub, profile: ctx.profile });
  const found = lookupToken(deps.tokens, { flag: ctx.token, key: profile.name ?? profile.hub });
  return { profile, hub: profile.hub, token: found?.token, tokenSource: found?.source };
}

export function resolveClient(ctx: Pick<Ctx, "hub" | "profile" | "token">, deps: ResolveDeps = realDeps()): { client: V1Api } & Resolved {
  const r = resolveAuth(ctx, deps);
  return { ...r, client: createV1Client({ baseUrl: r.hub, token: r.token, fetch: deps.fetch }) };
}

/** Resolve the hub and token for a command once, and build the SDK client. Later commands call `resolveClient(ctx)`. */
import os from "node:os";
import { createV1Client, type V1Api } from "@wolfpack/client";
import type { Ctx } from "./table.js";
import { resolveProfile, hasDefaultProfile, defaultHome, type ResolvedProfile } from "./profiles.js";
import { lookupToken, realExec, type TokenDeps, type TokenSource } from "./tokens.js";

export interface ResolveDeps {
  home: string;
  tokens: TokenDeps;
  fetch?: typeof fetch;
  /** This machine's paired hub (workerd hub.json): used only when no --hub, --profile or default profile names a hub, and its token only when none else is found. */
  joinedHub?: { hubUrl: string; token?: string };
  /** Warnings go to stderr by default. */ warn?: (message: string) => void;
}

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
  const joined = deps.joinedHub && !ctx.hub && !ctx.profile && !hasDefaultProfile(deps.home) ? deps.joinedHub : undefined;
  const profile = joined ? { name: undefined, hub: joined.hubUrl, workspace: undefined } : resolveProfile(deps.home, { hub: ctx.hub, profile: ctx.profile });
  const found =
    lookupToken(deps.tokens, { flag: ctx.token, key: profile.name ?? profile.hub }) ??
    (joined?.token ? { token: joined.token, source: "file" as TokenSource } : undefined);
  if (found && plainHttpRemote(profile.hub) && !warned.has(profile.hub)) {
    warned.add(profile.hub);
    (deps.warn ?? ((m) => console.error(m)))(`warning: sending a token to ${profile.hub} over plain http; use https unless this is a trusted network`);
  }
  return { profile, hub: profile.hub, token: found?.token, tokenSource: found?.source };
}

/** Hubs already warned about in this process. */
const warned = new Set<string>();

function plainHttpRemote(hub: string): boolean {
  try {
    const u = new URL(hub);
    if (u.protocol !== "http:") return false;
    const h = u.hostname.replace(/^\[|\]$/g, "");
    return !(h === "localhost" || h === "localhost." || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h));
  } catch {
    return false;
  }
}

export function resolveClient(ctx: Pick<Ctx, "hub" | "profile" | "token">, deps: ResolveDeps = realDeps()): { client: V1Api } & Resolved {
  const r = resolveAuth(ctx, deps);
  return { ...r, client: createV1Client({ baseUrl: r.hub, token: r.token, fetch: deps.fetch }) };
}

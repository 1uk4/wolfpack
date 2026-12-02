/** login, profile and whoami. Tokens are never printed: output names the source ("token: keychain"), not the value. */
import os from "node:os";
import { createV1Client } from "@wolfpack/client";
import { CliError } from "../cli/errors.js";
import { listProfiles, LOCAL_PROFILE, removeProfile, saveProfile, setDefaultProfile } from "../cli/profiles.js";
import { realDeps, resolveAuth, type ResolveDeps } from "../cli/resolve.js";
import { removeToken, storeToken } from "../cli/tokens.js";

export interface AuthDeps extends ResolveDeps {
  out: (line: string) => void;
  promptCode: () => Promise<string>;
}

export const realAuthDeps = async (): Promise<AuthDeps> => {
  const { prompt } = await import("../prompts.js");
  return { ...realDeps(), out: (s) => console.log(s), promptCode: () => prompt("Pairing code") };
};

export async function loginCmd(d: AuthDeps, o: { hub: string; code?: string; name?: string; label?: string }): Promise<void> {
  const name = o.name ?? "remote";
  if (name === LOCAL_PROFILE) throw new CliError("usage", "local is the implicit loopback profile; pick another --name");
  const code = o.code ?? (await d.promptCode());
  if (!code) throw new CliError("usage", "a pairing code is required (mint one on the hub: wolfpack device pair)");
  const hub = o.hub.replace(/\/+$/, "");
  const client = createV1Client({ baseUrl: hub, fetch: d.fetch });
  const res = await client.identity.pair({ body: { code, label: o.label ?? os.hostname().slice(0, 64), kind: "console" } });
  const where = storeToken(d.tokens, name, res.token);
  saveProfile(d.home, name, { hub });
  d.out(`logged in: profile ${name} -> ${hub} (token stored in ${where === "keychain" ? "the OS keychain" : "a 0600 file"})`);
}

export function profileLs(d: AuthDeps, json: boolean): void {
  const rows = listProfiles(d.home);
  if (json) return d.out(JSON.stringify(rows));
  for (const r of rows) d.out(`${r.default ? "*" : " "} ${r.name}  ${r.hub}${r.workspace ? `  workspace=${r.workspace}` : ""}`);
}

export function profileUse(d: AuthDeps, name: string): void {
  setDefaultProfile(d.home, name);
  d.out(`default profile: ${name}`);
}

export function profileRm(d: AuthDeps, name: string): void {
  removeProfile(d.home, name);
  removeToken(d.tokens, name);
  d.out(`removed profile ${name} and its stored token`);
}

/**
 * The hub has no "who am I" route for every token kind (GET /v1/tokens is console/browser only), so this shows what the CLI
 * resolved locally: profile, hub, workspace and where the token came from. It makes no network call.
 */
export async function whoamiCmd(d: AuthDeps, ctx: { hub?: string; profile?: string; token?: string }, json = false): Promise<void> {
  const r = resolveAuth(ctx, d);
  const view = { profile: r.profile.name ?? null, hub: r.hub, workspace: r.profile.workspace ?? null, token: r.tokenSource ?? "none" };
  if (json) return d.out(JSON.stringify(view));
  d.out(`profile: ${view.profile ?? "(--hub)"}`);
  d.out(`hub: ${view.hub}`);
  if (view.workspace) d.out(`workspace: ${view.workspace}`);
  d.out(`token: ${view.token}`);
}

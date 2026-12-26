/**
 * login, profile and whoami. Tokens are never printed: output names the source ("token: keychain"), not the value.
 * Every handler prints through `emit` (--json = exactly the data value, one JSON document on stdout).
 */
import os from "node:os";
import { createV1Client } from "@wolfpack/client";
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { listProfiles, LOCAL_PROFILE, removeProfile, saveProfile, setDefaultProfile } from "../cli/profiles.js";
import { realDeps, resolveAuth, type ResolveDeps } from "../cli/resolve.js";
import { removeToken, storeToken } from "../cli/tokens.js";

export interface AuthDeps extends ResolveDeps {
  /** Writes one chunk of stdout as given (emit adds the newline). */
  out: (chunk: string) => void;
  promptCode: () => Promise<string>;
}

export const realAuthDeps = async (): Promise<AuthDeps> => {
  const { prompt } = await import("../core/prompts.js");
  return { ...realDeps(), out: (s) => void process.stdout.write(s), promptCode: () => prompt("Pairing code") };
};

export async function loginCmd(d: AuthDeps, o: { hub: string; code?: string; name?: string; label?: string }, json = false): Promise<void> {
  const name = o.name ?? "remote";
  if (name === LOCAL_PROFILE) throw new CliError("usage", "local is the implicit loopback profile; pick another --name");
  if (!o.code && json) throw new UsageError("login asks for a pairing code; pass --code with --json");
  const code = o.code ?? (await d.promptCode());
  if (!code) throw new CliError("usage", "a pairing code is required (mint one on the hub: wolfpack device pair)");
  const hub = o.hub.replace(/\/+$/, "");
  const client = createV1Client({ baseUrl: hub, fetch: d.fetch });
  const res = await client.identity.pair({ body: { code, label: o.label ?? os.hostname().slice(0, 64), kind: "console" } });
  const where = storeToken(d.tokens, name, res.token);
  saveProfile(d.home, name, { hub });
  emit({ json }, d.out, {
    data: { profile: name, hub, tokenStore: where },
    human: `logged in: profile ${name} -> ${hub} (token stored in ${where === "keychain" ? "the OS keychain" : "a 0600 file"})`,
  });
}

export function profileLs(d: AuthDeps, json: boolean): void {
  const rows = listProfiles(d.home);
  emit({ json }, d.out, {
    data: rows,
    human: rows.map((r) => `${r.default ? "*" : " "} ${r.name}  ${r.hub}${r.workspace ? `  workspace=${r.workspace}` : ""}`).join("\n"),
  });
}

export function profileUse(d: AuthDeps, name: string, json = false): void {
  setDefaultProfile(d.home, name);
  emit({ json }, d.out, { data: { default: name }, human: `default profile: ${name}` });
}

export function profileRm(d: AuthDeps, name: string, json = false): void {
  removeProfile(d.home, name);
  const { warning } = removeToken(d.tokens, name);
  emit({ json }, d.out, {
    data: { removed: name, ...(warning ? { warning } : {}) },
    human: `removed profile ${name} and its stored token${warning ? `\nwarning: ${warning}` : ""}`,
  });
}

/**
 * The hub has no "who am I" route for every token kind (GET /v1/tokens is console/browser only), so this shows what the CLI
 * resolved locally: profile, hub, workspace and where the token came from. It makes no network call.
 */
export async function whoamiCmd(d: AuthDeps, ctx: { hub?: string; profile?: string; token?: string }, json = false): Promise<void> {
  const r = resolveAuth(ctx, d);
  const view = { profile: r.profile.name ?? null, hub: r.hub, workspace: r.profile.workspace ?? null, token: r.tokenSource ?? "none" };
  const human = [
    `profile: ${view.profile ?? "(--hub)"}`,
    `hub: ${view.hub}`,
    ...(view.workspace ? [`workspace: ${view.workspace}`] : []),
    `token: ${view.token}`,
  ].join("\n");
  emit({ json }, d.out, { data: view, human });
}

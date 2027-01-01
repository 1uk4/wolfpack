/**
 * machine add / status / rotate and update apply / rollback / status (07-cli §3, §4): SDK only, no SSH.
 * The hub reaches the machine through the machine command channel; an offline machine is exit 8, an unserved route
 * is `unavailable` until F5/F12 land.
 */
import type { CommandKind } from "@wolfpack/protocol";
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { c, table } from "../core/render.js";
import { guarded, type Io, type SdkDeps } from "./sdk-groups.js";

/** Defaults for a new machine's pack entry: `channel` is the schema default (stable); `roles` is `worker`, the common role in 03-pack.md's example (the schema's own default is none). */
export const MACHINE_DEFAULTS = { roles: ["worker"], channel: "stable" } as const;

const SAFE_URL = /^[A-Za-z0-9._:/-]+$/;
const isLoopback = (h: string) => h === "localhost" || h === "[::1]" || /^127\./.test(h);
const isPrivate = (h: string) =>
  /^(10\.|192\.168\.|169\.254\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || h.endsWith(".local");

/**
 * The URL a NEW machine uses to reach the hub, printed in the install line. A loopback or socket hub cannot be reached from another machine,
 * so it needs --hub-url; plain http is accepted only on a private network (the pairing code and token travel in it); the text is
 * limited to URL-safe characters and is also single-quoted when printed.
 */
export function installHubUrl(raw: string, explicit: boolean): string {
  const url = raw.replace(/\/+$/, "");
  if (!SAFE_URL.test(url)) throw new UsageError("the hub URL has characters outside A-Z a-z 0-9 . _ : / -; pass a plain URL with --hub-url");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new UsageError(`not a valid hub URL: ${url}`);
  }
  const where = explicit ? "--hub-url" : "the hub this CLI talks to";
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new UsageError(`${where} is not an http(s) URL; pass the URL other machines use with --hub-url (or WOLFPACK_PUBLIC_HUB_URL)`);
  if (isLoopback(u.hostname))
    throw new UsageError(
      `${where} is a loopback address that another machine cannot reach; pass the URL other machines use with --hub-url (or WOLFPACK_PUBLIC_HUB_URL)`,
    );
  if (u.protocol === "http:" && !isPrivate(u.hostname))
    throw new UsageError(`${where} is plain http on a public address; the pairing code would cross the network unencrypted. Use an https URL with --hub-url`);
  return url;
}

/**
 * Writes the machine into the pack (pack.patch with If-Match, as a merge patch) and mints a pairing code. Real registration and
 * provisioning of the machine itself stays with F12. The new machine pairs itself with the code; no token is ever printed.
 */
export async function machineAdd(d: SdkDeps, io: Io, name: string, opts: { roles?: string[]; channel?: string; hubUrl?: string } = {}): Promise<void> {
  // The URL the new machine reaches the hub at: --hub-url / WOLFPACK_PUBLIC_HUB_URL when the CLI's own URL is local, else the hub this CLI talks to.
  const given = opts.hubUrl ?? process.env.WOLFPACK_PUBLIC_HUB_URL;
  const hubUrl = installHubUrl(given ?? d.hub.baseUrl, given !== undefined); // before any write: a refused URL changes nothing
  const q = (s: string) => `'${s}'`;
  const oneLiner = (code: string) =>
    `curl -fsSL ${q(`${hubUrl}/v1/install`)} | sh -s -- --hub ${q(hubUrl)} --code ${q(code)}${opts.channel ? ` --channel ${channel}` : ""}`;
  const channel = opts.channel ?? MACHINE_DEFAULTS.channel;
  if (channel !== "stable" && channel !== "main") throw new UsageError(`--channel is stable or main, got "${channel}"`);
  const roles = opts.roles?.length ? opts.roles : [...MACHINE_DEFAULTS.roles];
  const machine = await guarded("pack", async () => {
    const cur = await d.client.pack.get();
    if (Object.hasOwn((cur.pack.machines ?? {}) as object, name))
      throw new CliError("conflict", `machine ${name} is already in the pack (see: wolfpack machine ls)`);
    return d.client.pack.patch({ body: { patch: { machines: { [name]: { roles, channel } } } } }, { ifMatch: cur.etag });
  });
  let pairing: Awaited<ReturnType<typeof d.client.identity.mintPairingCode>>;
  try {
    pairing = await d.client.identity.mintPairingCode({ body: { label: name, scope: `machine:${name}` } });
  } catch (e) {
    // No rollback: the pack entry stays, so say so and how to go on.
    const code = (e as { code?: unknown }).code;
    throw new CliError(
      typeof code === "string" ? code : "failed",
      `machine ${name} was added to the pack but is not paired: ${e instanceof Error ? e.message : String(e)}. Retry with \`wolfpack device pair\`, or remove it from the pack: wolfpack pack edit machines.${name}=null (that fails with "unknown machine" while a wolf still uses it: move or retire those wolves first)`,
    );
  }
  const data = {
    machine: { name, roles, channel, revision: machine.revision },
    code: pairing.code,
    expiresAt: pairing.expiresAt,
    install: oneLiner(pairing.code),
  };
  emit(io, d.write, {
    data,
    human: [
      c.green(`✓ machine ${name} added to the pack (roles ${roles.join(",")}, channel ${channel})`),
      `pairing code: ${c.bold(pairing.code)} (expires ${pairing.expiresAt})`,
      "on the new machine (Wolfpack installed), run this one line (no SSH, no agent):",
      `  ${oneLiner(pairing.code)}`,
    ].join("\n"),
  });
}

export async function machineStatus(d: SdkDeps, io: Io, machine: string): Promise<void> {
  const data = await d.ops.status({ machine });
  emit(io, d.write, {
    data,
    human: data.wolves.length
      ? table(
          ["WOLF", "STATE"],
          data.wolves.map((w) => [w.name, w.state]),
        )
      : `${machine}: no wolves`,
  });
}

async function machineCommand(d: SdkDeps, io: Io, machine: string, kind: CommandKind, args: Record<string, unknown> | undefined, done: string): Promise<void> {
  const data = await d.client.machines.command({ path: { id: machine }, body: { kind, ...(args ? { args } : {}) } });
  // The hub waits for the machine: a not-sent (offline, unsupported), a timeout or a refusal comes back as ok:false, never as a queued command.
  if (!data.ok)
    throw new CliError(
      data.code === "not_sent_offline" ? "machine_offline" : "failed",
      `${machine}: ${data.message ?? data.code ?? "the machine did not run the command"}`,
    );
  emit(io, d.write, { data, human: c.green(`✓ ${done} (command ${data.id})`) });
}

export const machineRotate = (d: SdkDeps, io: Io, machine: string) =>
  machineCommand(d, io, machine, "rotate", undefined, `key rotation started on ${machine}; confirm with: wolfpack machine key-ack ${machine} <fingerprint>`);

export async function updateApply(d: SdkDeps, io: Io, machine: string, version?: string): Promise<void> {
  if (version) throw new UsageError("--version is not supported yet: update apply installs the channel latest");
  return machineCommand(d, io, machine, "update.run", undefined, `update started on ${machine}`);
}

export const updateRollback = (d: SdkDeps, io: Io, machine: string) =>
  machineCommand(d, io, machine, "update.rollback", undefined, `rollback started on ${machine}`);

export async function updateStatus(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.updates.get();
  emit(io, d.write, {
    data,
    human: `channel ${data.channel}\n${table(
      ["COMPONENT", "MACHINE", "CURRENT", "AVAILABLE"],
      data.components.map((x) => [x.name, x.machine ?? "-", x.current ?? "-", x.available ?? "-"]),
    )}`,
  });
}

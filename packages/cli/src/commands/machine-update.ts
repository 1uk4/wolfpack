/**
 * machine add / status / rotate and update apply / rollback / status (07-cli §3, §4): SDK only, no SSH.
 * The hub reaches the machine through the machine command channel; an offline machine is exit 8, an unserved route
 * is `unavailable` until F5/F12 land.
 */
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { UsageError } from "../cli/parse.js";
import { c, table } from "../render.js";
import { guarded, type Io, type SdkDeps } from "./sdk-groups.js";

/** Defaults for a new machine's pack entry: `channel` is the schema default (stable); `roles` is `worker`, the common role in 03-pack.md's example (the schema's own default is none). */
export const MACHINE_DEFAULTS = { roles: ["worker"], channel: "stable" } as const;

/**
 * Writes the machine into the pack (pack.patch with If-Match, as a merge patch) and mints a pairing code. Real registration and
 * provisioning of the machine itself stays with F12. The new machine pairs itself with the code; no token is ever printed.
 */
export async function machineAdd(d: SdkDeps, io: Io, name: string, opts: { roles?: string[]; channel?: string; installer?: string } = {}): Promise<void> {
  // The installer command is configuration (WOLFPACK_INSTALLER_CMD); until a hub install route publishes one, the line shows a placeholder.
  const installer = opts.installer ?? process.env.WOLFPACK_INSTALLER_CMD ?? "<installer-command>";
  const channel = opts.channel ?? MACHINE_DEFAULTS.channel;
  if (channel !== "stable" && channel !== "main") throw new UsageError(`--channel is stable or main, got "${channel}"`);
  const roles = opts.roles?.length ? opts.roles : [...MACHINE_DEFAULTS.roles];
  const machine = await guarded("pack", async () => {
    const cur = await d.client.pack.get();
    if (Object.hasOwn((cur.pack.machines ?? {}) as object, name)) throw new CliError("conflict", `machine ${name} is already in the pack (see: wolfpack machine ls)`);
    return d.client.pack.patch({ body: { patch: { machines: { [name]: { roles, channel } } } } }, { ifMatch: cur.etag });
  });
  let pairing: Awaited<ReturnType<typeof d.client.identity.mintPairingCode>>;
  try {
    pairing = await d.client.identity.mintPairingCode({ body: { label: name } });
  } catch (e) {
    // No rollback: the pack entry stays, so say so and how to go on.
    const code = (e as { code?: unknown }).code;
    throw new CliError(
      typeof code === "string" ? code : "failed",
      `machine ${name} was added to the pack but is not paired: ${e instanceof Error ? e.message : String(e)}. Retry with \`wolfpack device pair\`, or remove it from the pack: wolfpack pack edit machines.${name}=null (that fails with "unknown machine" while a wolf still uses it: move or retire those wolves first)`,
    );
  }
  const data = { machine: { name, roles, channel, revision: machine.revision }, code: pairing.code, expiresAt: pairing.expiresAt };
  emit(io, d.write, {
    data,
    human: [
      c.green(`✓ machine ${name} added to the pack (roles ${roles.join(",")}, channel ${channel})`),
      `pairing code: ${c.bold(pairing.code)} (expires ${pairing.expiresAt})`,
      "on the new machine, run the Wolfpack installer and give it this pairing code (no SSH, no agent):",
      `  ${installer} --pair machine:${name} --code ${pairing.code}`,
      ...(opts.installer ?? process.env.WOLFPACK_INSTALLER_CMD ? [] : [c.dim("  (placeholder: set WOLFPACK_INSTALLER_CMD; the published installer arrives with the hub's install route)")]),
    ].join("\n"),
  });
}

export async function machineStatus(d: SdkDeps, io: Io, machine: string): Promise<void> {
  const data = await d.ops.status({ machine });
  emit(io, d.write, { data, human: data.wolves.length ? table(["WOLF", "STATE"], data.wolves.map((w) => [w.name, w.state])) : `${machine}: no wolves` });
}

async function machineCommand(d: SdkDeps, io: Io, machine: string, command: string, args: Record<string, unknown> | undefined, done: string): Promise<void> {
  const data = await d.client.machines.command({ path: { id: machine }, body: { command, ...(args ? { args } : {}) } });
  emit(io, d.write, { data, human: c.green(`✓ ${done} (command ${data.commandId}); it runs when the machine picks it up`) });
}

export const machineRotate = (d: SdkDeps, io: Io, machine: string) =>
  machineCommand(d, io, machine, "rotate", undefined, `key rotation queued on ${machine}; confirm with: wolfpack machine key-ack ${machine} <fingerprint>`);

export const updateApply = (d: SdkDeps, io: Io, machine: string, version?: string) =>
  machineCommand(d, io, machine, "update.apply", version ? { version } : undefined, `update queued for ${machine}`);

export const updateRollback = (d: SdkDeps, io: Io, machine: string) =>
  machineCommand(d, io, machine, "update.rollback", undefined, `rollback queued for ${machine}`);

export async function updateStatus(d: SdkDeps, io: Io): Promise<void> {
  const data = await d.client.updates.get();
  emit(io, d.write, { data, human: `channel ${data.channel}\n${table(["COMPONENT", "CURRENT", "AVAILABLE"], data.components.map((x) => [x.name, x.current, x.available ?? "-"]))}` });
}

/**
 * machine add / status / rotate and update apply / rollback / status (07-cli §3, §4): SDK only, no SSH.
 * The hub reaches the machine through the machine command channel; an offline machine is exit 8, an unserved route
 * is `unavailable` until F5/F12 land.
 */
import { CliError } from "../cli/errors.js";
import { emit } from "../cli/output.js";
import { c, table } from "../render.js";
import type { Io, SdkDeps } from "./sdk-groups.js";

/** Registers the machine and mints a pairing code. The new machine pairs itself with the code; no token is ever printed. */
export async function machineAdd(d: SdkDeps, io: Io, name: string): Promise<void> {
  const machine = await d.client.machines.create({ body: { name } });
  let pairing: Awaited<ReturnType<typeof d.client.identity.mintPairingCode>>;
  try {
    pairing = await d.client.identity.mintPairingCode({ body: { label: name } });
  } catch (e) {
    // No rollback: the machine row stays, so say so and how to go on.
    const code = (e as { code?: unknown }).code;
    throw new CliError(
      typeof code === "string" ? code : "failed",
      `machine ${name} was created but is not paired: ${e instanceof Error ? e.message : String(e)}. Retry with \`wolfpack device pair\`, or remove it with \`wolfpack machine rm ${name}\` and add it again.`,
    );
  }
  const data = { machine, code: pairing.code, expiresAt: pairing.expiresAt };
  emit(io, d.write, {
    data,
    human: [
      c.green(`✓ machine ${machine.name ?? machine.id} registered`),
      `pairing code: ${c.bold(pairing.code)} (expires ${pairing.expiresAt})`,
      "run on the new machine:",
      "  # one-liner arrives with F5 (the machine bootstrap is not defined yet)",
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

/**
 * wolf.yaml generation (docs/design/restructure/03-pack.md §1): one wolf's wolf.yaml is built from pack.yaml (shared) and
 * local.yaml (this machine). Pure: no filesystem, no clock. The caller writes the text. Never hand-edited.
 */
import { isAbsolute, join, resolve } from "node:path";
import { WolfFileSchema } from "@wolfpack/engine";
import { readableWorkspaces, type LocalFile, type PackFile } from "@wolfpack/protocol";
import { stringify } from "yaml";

/** `<stateDir>/local.yaml`: the machine's own file, next to the other per-machine state. */
export function localFile(stateDir: string): string {
  return join(stateDir, "local.yaml");
}

export interface GeneratedWolfYaml {
  object: Record<string, unknown>;
  yaml: string;
}

/** A relative path resolves against local.base (output is absolute); without a base it must already be absolute (or `~/`). */
function resolvePath(p: string, base: string | undefined, what: string): string {
  if (isAbsolute(p) || p === "~" || p.startsWith("~/")) return p;
  if (!base) throw new Error(`${what} "${p}" is relative and local.yaml has no base`);
  return resolve(base, p);
}

/** Build one wolf's wolf.yaml. Throws when the wolf is not in the pack, is retired, has no machine, belongs to another machine, has a relative path with no base, or the result is not a valid wolf.yaml. */
export function generateWolfYaml(pack: PackFile, local: LocalFile, wolfName: string): GeneratedWolfYaml {
  const wolf = pack.wolves[wolfName];
  if (!wolf) throw new Error(`pack has no wolf "${wolfName}"`);
  if (wolf.status === "retired") throw new Error(`wolf "${wolfName}" is retired`);
  if (wolf.machine === undefined) throw new Error(`wolf "${wolfName}" has no machine in the pack`);
  if (wolf.machine !== local.machine) {
    throw new Error(`wolf "${wolfName}" belongs to machine "${wolf.machine}", not "${local.machine}"`);
  }
  const tools = wolf.runtime?.tools ?? wolf.tools;
  const readable = readableWorkspaces(wolf.roles);
  const librarian = Object.values(wolf.roles ?? {}).includes("librarian");
  const memory = { ...(wolf.runtime?.memory ?? {}), ...(librarian ? { librarian: true } : {}) };
  const port = local.ports?.[wolfName];
  const cwdRaw = local.cwd?.[wolfName];
  const cwd = cwdRaw === undefined ? undefined : resolvePath(cwdRaw, local.base, `cwd of "${wolfName}"`);
  const identity = wolf.persona?.identity === undefined ? undefined : resolvePath(wolf.persona.identity, local.base, `persona.identity of "${wolfName}"`);
  const object: Record<string, unknown> = {
    name: wolfName,
    // NOTE: wolf.yaml `workspaces:` is overloaded (list = KB workspaces, mapping = worktree config {root, autosquash}).
    // This writes the list, leaving no room for the worktree block; F12 must move that block before generated files replace hand-written ones.
    ...(readable.length ? { workspaces: readable } : {}),
    ...(tools ? { tools } : {}),
    ...(wolf.tiers ? { tiers: wolf.tiers } : {}),
    ...(wolf.models ? { models: wolf.models } : {}),
    ...(wolf.persona?.color ? { color: wolf.persona.color } : {}),
    ...(identity ? { identity } : {}),
    ...(cwd ? { cwd } : {}),
    ...(wolf.plugins.length ? { plugins: wolf.plugins } : {}),
    ...(port !== undefined ? { serve: { port } } : {}),
    ...(wolf.runtime?.subagents !== undefined ? { subagents: { maxRunning: wolf.runtime.subagents } } : {}),
    ...(local.sandbox !== undefined ? { sandbox: local.sandbox } : {}),
    ...(Object.keys(memory).length ? { memory } : {}),
  };
  const parsed = WolfFileSchema.safeParse(object);
  if (!parsed.success) {
    throw new Error(`generated wolf.yaml for "${wolfName}" is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return { object, yaml: stringify(object) };
}

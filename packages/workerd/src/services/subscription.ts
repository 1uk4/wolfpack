/**
 * The machine's update subscription file (work-wolfpack-j5cXJoQ): `{schema:1, channel: stable|main, mode: off|button|auto}`, read by
 * scripts/auto-update.mjs (and auto-update-mac.mjs). Same format and validation as the old console's PUT /api/health/subscription.
 * On a Linux host deploy/auto-update/updater-lib.sh prepare_subscription_dir makes the directory root:workerd-wolves 0775 and the file 0664,
 * so workerd (user workerd-wolves) can replace it. A machine without the directory has no updater here: `not_managed`, nothing created.
 */
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SUBSCRIPTION_CHANNELS, SUBSCRIPTION_MODES, UPDATE_COMPONENTS, type SubscriptionComponents, type SubscriptionData } from "@wolfpack/protocol";

export type SubscriptionResult = { ok: true; data: SubscriptionData } | { ok: false; code: "not_managed" | "invalid_args" | "internal"; message: string };

const NOT_MANAGED = { ok: false, code: "not_managed", message: "updates are not managed on this machine" } as const;

function managed(file: string): boolean {
  try {
    return statSync(dirname(file)).isDirectory();
  } catch {
    return false;
  }
}

/** The valid overrides of a parsed `components` value; anything else is dropped. wolfd's auto is kept in the file (the updater ignores it). */
function cleanComponents(v: unknown): SubscriptionComponents | undefined {
  if (!v || typeof v !== "object") return undefined;
  const out: SubscriptionComponents = {};
  for (const c of UPDATE_COMPONENTS) {
    const m = SUBSCRIPTION_MODES.find((x) => x === (v as Record<string, unknown>)[c]);
    if (m) out[c] = m;
  }
  return Object.keys(out).length ? out : undefined;
}

function currentComponents(file: string): SubscriptionComponents | undefined {
  try {
    return cleanComponents((JSON.parse(readFileSync(file, "utf8")) as { components?: unknown } | null)?.components);
  } catch {
    return undefined;
  }
}

/** The saved subscription; invalid parts fall back to stable + button, like the updater. A missing or corrupt file: `exists: false` with the defaults. */
export function readSubscriptionFile(file: string): SubscriptionResult {
  if (!managed(file)) return NOT_MANAGED;
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as Partial<SubscriptionData> | null;
    return {
      ok: true,
      data: {
        exists: true,
        channel: SUBSCRIPTION_CHANNELS.find((c) => c === s?.channel) ?? "stable",
        mode: SUBSCRIPTION_MODES.find((m) => m === s?.mode) ?? "button",
        components: cleanComponents(s?.components) ?? {},
      },
    };
  } catch {
    return { ok: true, data: { exists: false, channel: "stable", mode: "button", components: {} } };
  }
}

/** Validates, then replaces the file atomically (temp file in the same directory, then rename), mode 0664. */
export function writeSubscriptionFile(file: string, body: unknown): SubscriptionResult {
  const b = body as Partial<SubscriptionData> | null;
  const channel = SUBSCRIPTION_CHANNELS.find((c) => c === b?.channel);
  // Omitted `mode` keeps the stored one (default button when nothing is stored): a channel-only save must not turn auto off.
  const storedMode = b?.mode === undefined && managed(file) ? readSubscriptionFile(file) : undefined;
  const mode = b?.mode === undefined ? (storedMode?.ok ? storedMode.data.mode : "button") : SUBSCRIPTION_MODES.find((m) => m === b?.mode);
  if (
    b?.components !== undefined &&
    (typeof b.components !== "object" ||
      b.components === null ||
      Object.entries(b.components).some(([k, v]) => !UPDATE_COMPONENTS.some((c) => c === k) || !SUBSCRIPTION_MODES.some((m) => m === v)))
  )
    return { ok: false, code: "invalid_args", message: "components must map console|hubd|wolfd|workerd to off|button|auto" };
  // Omitted `components` keeps what is saved (a channel-only save must not wipe the overrides); `{}` clears them.
  const saved = b?.components === undefined && managed(file) ? currentComponents(file) : undefined;
  const components = b?.components === undefined ? saved : cleanComponents(b.components);
  if (!channel || !mode) return { ok: false, code: "invalid_args", message: "args must be {channel: stable|main, mode: off|button|auto}" };
  if (!managed(file)) return NOT_MANAGED;
  const tmp = `${file}.${process.pid}.tmp`;
  let runtime: string | undefined;
  try {
    const r = (JSON.parse(readFileSync(file, "utf8")) as { runtime?: unknown } | null)?.runtime;
    if (r === "source" || r === "bundle") runtime = r; // the dev switch survives a channel or mode save
  } catch {
    /* none saved */
  }
  try {
    writeFileSync(tmp, `${JSON.stringify({ schema: 1, channel, mode, ...(runtime ? { runtime } : {}), ...(components ? { components } : {}) })}\n`, {
      mode: 0o664,
    });
    chmodSync(tmp, 0o664); // the umask may strip group write; root's updater and hubd only read it, workerd-wolves must be able to replace it again
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    return { ok: false, code: "internal", message: `could not save the subscription (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  }
  return { ok: true, data: { channel, mode, components: components ?? {} } };
}

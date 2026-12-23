// A machine command answers with a result, never an error, when the machine did not run it (the hub sends 409 not-sent and 504 timeout as bodies).
// `ranCommand` turns a not-ok result into a thrown Error with plain words, so a mutation hook (`useNoticed`) shows it as a failure.
export interface CommandResult {
  id: string;
  ok: boolean;
  code?: string;
  message?: string;
}

const WORDS: Record<string, string> = {
  not_sent_offline: "That machine is offline, so it did not get the command.",
  not_sent_unsupported: "That machine is too old to run this command. Update it first.",
  timeout: "The machine did not answer in time. It may still be working; check again in a minute.",
  update_busy: "An update is already running on that machine.",
  up_to_date: "That machine is already up to date.",
  rejected_key: "The machine refused that key.",
  bad_seal: "The machine could not open the key. Try again.",
  replay: "The machine had already seen that request. Try again.",
  store_failed: "The machine could not store the key.",
  not_managed: "Updates are not managed on that machine.",
};

/** The command's result when the machine ran it; throws the failure in plain words otherwise. */
export async function ranCommand(p: Promise<CommandResult>): Promise<CommandResult> {
  const r = await p;
  if (r.ok) return r;
  throw new Error((r.code && WORDS[r.code]) || r.message || "The machine could not run the command.");
}

/** `update.run` / `update.apply`: "an update is already running" is not a failure, the machine is doing what was asked; the row then reads Updating… from the updater's own status. */
export async function ranUpdate(p: Promise<CommandResult>): Promise<CommandResult> {
  const r = await p;
  return !r.ok && r.code === "update_busy" ? { ...r, ok: true } : ranCommand(Promise.resolve(r));
}

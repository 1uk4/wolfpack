// A hub error in plain words for a view's notice or error state.

/** `plain` keeps the generic owner line for a forbidden load: friendlyLoadError reads it as "only the owner can see ..." and the hub text would hide that. */
export function refusalText(e: unknown, opts: { plain?: boolean } = {}): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "forbidden") {
    const hubMessage = e instanceof Error && !opts.plain ? e.message.trim() : "";
    return hubMessage || "Only the owner can do that. The hub refused it.";
  }
  if (code === "machine_offline") return "That machine is offline, so it did not get the command.";
  if (code === "update_busy") return "An update is already running on that machine.";
  if (code === "conflict" || code === "precondition_failed") return "The pack changed meanwhile. Reload and try again.";
  return e instanceof Error ? e.message : "The hub refused it.";
}

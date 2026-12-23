// A hub error in plain words for a view's notice or error state.

export function refusalText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "forbidden") return "Only the owner can do that. The hub refused it.";
  if (code === "machine_offline") return "That machine is offline, so it did not get the command.";
  if (code === "update_busy") return "An update is already running on that machine.";
  if (code === "conflict" || code === "precondition_failed") return "The pack changed meanwhile. Reload and try again.";
  return e instanceof Error ? e.message : "The hub refused it.";
}

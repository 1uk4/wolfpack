// A hub error in plain words for a view's notice or error state.

const messageOf = (e: unknown): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m.trim() : "";
};

export function refusalText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "forbidden") {
    return messageOf(e) || "Only the owner can do that. The hub refused it.";
  }
  if (code === "machine_offline") return "That machine is offline, so it did not get the command.";
  if (code === "update_busy") return "An update is already running on that machine.";
  if (code === "conflict" || code === "precondition_failed") return "The pack changed meanwhile. Reload and try again.";
  return messageOf(e) || "The hub refused it.";
}

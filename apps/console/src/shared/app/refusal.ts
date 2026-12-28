// A hub error in plain words for a view's notice or error state.

const messageOf = (e: unknown): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m.trim() : "";
};

// The hub's two ways of saying "this login is not an owner". Both arrive as the general `forbidden` code, so the message tells them apart.
const NOT_OWNER = /^(a device-scoped token cannot do this|only an owner device can (do this|change the pack))$/;

/** Plain words for those refusals, or null for any other message. Kept under 140 characters: some views cut there. */
export function notOwnerText(message: string): string | null {
  if (!NOT_OWNER.test(message)) return null;
  return "This device isn't marked as yours. On the hub's computer, run wolfpack device ls, then wolfpack device owner <its id>, and reload.";
}

export function refusalText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "forbidden") {
    return notOwnerText(messageOf(e)) ?? (messageOf(e) || "Only the owner can do that. The hub refused it.");
  }
  if (code === "machine_offline") return "That machine is offline, so it did not get the command.";
  if (code === "update_busy") return "An update is already running on that machine.";
  if (code === "conflict" || code === "precondition_failed") return "The pack changed meanwhile. Reload and try again.";
  return messageOf(e) || "The hub refused it.";
}

// A hub error in plain words for a view's notice or error state.
import { isNotOwnerRefusal } from "@wolfpack/protocol";

const messageOf = (e: unknown): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m.trim() : "";
};

/** Plain words for the hub's "this login is not an owner" refusals, or null for any other message. Kept under 140 characters: some views cut there. */
export function notOwnerText(message: string): string | null {
  if (!isNotOwnerRefusal(message)) return null;
  return "This device isn't marked as yours. On the hub's computer, run wolfpack device owner <id>. Its id is in Settings, Connections.";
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

/** Plain text of a message: its string content, or the text blocks of its content array joined together. */
export function textOf(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Array<{ type: string; text?: string }>)
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
}

export function unreadMessage(state: string, kept: boolean, texts: readonly string[], files: boolean, dropped: readonly string[]): string {
  const why = state === "failed" ? "failed" : state === "stopped" ? "was stopped" : "is no longer running";
  const said = JSON.stringify(texts.join("\n\n"));
  const lost = dropped.length ? ` Not kept, as you did not write it: ${JSON.stringify(dropped.join("\n\n"))}` : "";
  return kept
    ? `Not re-sent, because the sub-agent ${why}. Kept${files ? " (without attachments)" : ""}, and delivered if it is resumed: ${said}${lost}`
    : `Not re-sent and not kept, because the sub-agent ${why}: ${said}`;
}

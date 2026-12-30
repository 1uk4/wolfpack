export function toolAskIdOf(card: { meta?: Record<string, unknown> | undefined } | undefined): string | null {
  const askId = card?.meta?.["askId"];
  return card?.meta?.["row"] === "tool-ask" && typeof askId === "string" ? askId : null;
}

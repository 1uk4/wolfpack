export interface RawResult {
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

export function textOf({ content = [], structuredContent }: RawResult): string {
  const parts = content.map((block) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown };
    if (type === "text" && typeof text === "string") return text;
    return `[${typeof type === "string" ? type : "unknown content"} left out]`;
  });
  const hasText = content.some((block) => (block as { type?: unknown } | null)?.type === "text");
  if (!hasText && structuredContent !== undefined) parts.push(JSON.stringify(structuredContent));
  return parts.join("\n");
}

export function cap(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, max)}\n[cut off: ${max} of ${text.length} characters shown]`, truncated: true };
}

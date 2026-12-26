/** History-section parsing: the `- ...` lines of an entry's final `## History` section. */
export const HISTORY_HEADING = /^## History[ \t]*$/m;

/** The `- ...` lines of an entry's final `## History` section. */
export function historyLines(markdown: string): string[] {
  return bodyHistory(markdown.replace(/^---\n[\s\S]*?\n---\n?/, ""));
}

export function bodyHistory(body: string): string[] {
  const at = body.search(HISTORY_HEADING);
  if (at < 0) return [];
  const section = body.slice(at).replace(HISTORY_HEADING, "");
  const next = section.search(/^## /m);
  return (next < 0 ? section : section.slice(0, next))
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "));
}

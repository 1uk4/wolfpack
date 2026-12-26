/** Text clean-up for a work item's working document and Record before they are drawn. */

/** Removes HTML comments such as `<!-- src:note-<uuid> -->` (they are bookkeeping, never meant to be read). */
export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/**
 * The working document as shown: comments stripped, the Record section removed (the Record has its own section on the page),
 * and any heading with nothing under it (no text in it or in its subsections) dropped.
 */
export function tidyWorkBody(text: string): string {
  const lines = stripHtmlComments(text).split("\n");
  let fence = false;
  const heads: { at: number; level: number; title: string }[] = [];
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : HEADING.exec(line);
    if (m) heads.push({ at: i, level: m[1]!.length, title: m[2]!.trim() });
  });
  const drop = new Set<number>();
  for (let h = 0; h < heads.length; h++) {
    const { at, level, title } = heads[h]!;
    let end = lines.length;
    for (let n = h + 1; n < heads.length; n++)
      if (heads[n]!.level <= level) {
        end = heads[n]!.at;
        break;
      }
    const isRecord = title.toLowerCase() === "record";
    const headAt = new Set(heads.map((x) => x.at));
    let hasText = false;
    for (let i = at + 1; i < end && !hasText; i++) if (!headAt.has(i) && lines[i]!.trim() !== "") hasText = true;
    if (isRecord || !hasText) for (let i = at; i < end; i++) drop.add(i);
  }
  return lines.filter((_, i) => !drop.has(i)).join("\n");
}

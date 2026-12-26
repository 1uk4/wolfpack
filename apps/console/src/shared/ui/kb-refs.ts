// Knowledge entry references (`kb-<domain>-<id>`) in a text. Shared, so Work's detail page can list them without importing the Knowledge system.

/** The references in order of first appearance, without repeats. */
export function kbRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bkb-[a-z0-9][a-z0-9-]{0,38}-[0-9A-Za-z]{7}\b/g)) if (!out.includes(m[0])) out.push(m[0]);
  return out;
}

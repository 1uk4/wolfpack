// What "Make it a loop" starts the Prompt field with, and why a typed prompt cannot be saved. The rules are the hub's own (kb-core).
import { assertSectionText, demoteHeadings, fenceMap, replaceSection } from "@wolfpack/kb-core/section-edit";
import { promptSection } from "@wolfpack/kb-core/work";

/** The item's own Prompt section; "" when it has none. */
export const currentPrompt = (body: string): string => promptSection(body);

const SECTION_HEADING = /^##[ \t]+(?:Plan|Notes|Record|Prompt)[ \t]*$/;

/** Without the title line and the section headings with nothing under them. Fenced code is left as it is. */
function ownLines(text: string, title: string): string {
  const all = text.split("\n");
  const code = fenceMap(all).fenced;
  const kept = all.flatMap((line, i) => (!code[i] && line.trim() === `# ${title.trim()}` ? [] : [{ line, code: code[i] }]));
  const empty = (i: number): boolean => {
    const next = kept.slice(i + 1).find((l) => l.line.trim() !== "");
    return !next || (!next.code && /^#{1,2}[ \t]/.test(next.line));
  };
  return kept
    .filter((l, i) => l.code || !SECTION_HEADING.test(l.line) || !empty(i))
    .map((l) => l.line)
    .join("\n");
}

/** The owner's own text of an item body, with headings made small enough for a section; "" for a new item. The title and the Record (the item's history) are not part of it. */
export function carriedPrompt(body: string, title: string): string {
  let text = body.replace(/\r\n?/g, "\n");
  try {
    text = replaceSection(text, "record", "");
  } catch {
    // Two Record headings: which one is history is a guess, so both are carried for the owner to edit.
  }
  return demoteHeadings(`${ownLines(text, title).trim()}\n`).trim();
}

/** Why this text cannot be a prompt, in the owner's words; undefined when it can. */
export function promptProblem(text: string): string | undefined {
  if (!text.trim()) return "Write the prompt the wolf runs";
  try {
    assertSectionText(text);
    return undefined;
  } catch {
    return demoteHeadings(text) === text.replace(/\r\n?/g, "\n")
      ? "The prompt cannot be saved as written. Check it for large headings or an unclosed code block."
      : "Start heading lines with ### instead of # or ##, and close any open ``` code block.";
  }
}

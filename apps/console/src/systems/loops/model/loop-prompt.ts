// What "Make it a loop" starts the Prompt field with, and why a typed prompt cannot be saved. The rules are the hub's own (kb-core).
import { assertSectionText, demoteHeadings, replaceSection } from "@wolfpack/kb-core/section-edit";
import { promptSection } from "@wolfpack/kb-core/work";

export const hasPrompt = (body: string): boolean => promptSection(body) !== "";

// A section heading with nothing under it.
const EMPTY_SECTION = /^##[ \t]+(?:Plan|Notes|Record|Prompt)[ \t]*\n(?:[ \t]*\n)*(?=#{1,2}[ \t]|(?![\s\S]))/gm;

/** The owner's own text of an item body, with headings made small enough for a section; "" for a new item. The title and the Record (the item's history) are not part of it. */
export function carriedPrompt(body: string, title: string): string {
  let text = body.replace(/\r\n?/g, "\n");
  try {
    text = replaceSection(text, "record", "");
  } catch {
    // Two Record headings: which one is history is a guess, so both are carried for the owner to edit.
  }
  const own = text
    .split("\n")
    .filter((line) => line.trim() !== `# ${title}`)
    .join("\n");
  return demoteHeadings(`${own.trim()}\n`.replace(EMPTY_SECTION, "")).trim();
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

/** The notes on finished subjects: `<den>/notes/<thread id>.md`, and one side file per press that the wolf writes. */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MAX_BYTES = 256 * 1024;
const CUT = "\n(cut)\n";

const stem = (den: string, threadId: string) => resolve(den, "notes", ...threadId.split("/").filter((s) => s && s !== "." && s !== ".."));
export const notesPath = (den: string, threadId: string): string => `${stem(den, threadId)}.md`;
export const sideNotesPath = (den: string, threadId: string, pressId: string): string => `${stem(den, threadId)}.${pressId}.new.md`;

/** Only "file not found" reads as absent: any other failure must not look like an empty file and overwrite it. */
function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

export const hasNotes = (den: string, threadId: string): boolean => read(notesPath(den, threadId)) !== undefined;

export function clearSides(den: string, threadId: string, keep: string): void {
  const dir = dirname(stem(den, threadId));
  const prefix = `${basename(stem(den, threadId))}.`;
  const own = basename(sideNotesPath(den, threadId, keep));
  for (const name of existsSync(dir) ? readdirSync(dir) : [])
    if (name !== own && name.startsWith(prefix) && name.endsWith(".new.md")) rmSync(join(dir, name), { force: true });
}

/** Puts this press's side file on top of the notes, in place of an earlier section of the same press. The oldest sections go first when full. */
export function addNotes(den: string, threadId: string, pressId: string): void {
  const added = read(sideNotesPath(den, threadId, pressId))?.trim();
  if (!added) return;
  const path = notesPath(den, threadId);
  const marker = `<!-- fresh-start ${pressId} -->\n`;
  const old = (read(path) ?? "").split(/^(?=<!-- fresh-start [A-Za-z0-9-]+ -->$)/m).filter((s) => s && !s.startsWith(marker));
  const sections = [`${marker}${added}\n\n`, ...old];
  while (sections.length > 1 && Buffer.byteLength(sections.join("")) > MAX_BYTES) sections.pop();
  let text = sections.join("");
  if (Buffer.byteLength(text) > MAX_BYTES) {
    // A character split by the cut is dropped, not written as a replacement mark.
    const head = Buffer.from(text).subarray(0, MAX_BYTES - CUT.length);
    text = new TextDecoder().decode(head, { stream: true }) + CUT;
  }
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

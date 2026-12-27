// A SKILL.md as the fields the editor shows. Only the `description` line, the typed-only line and the body are ever rewritten; every other byte stays.
import { isTypedOnlySkill, parseSkillFrontmatter } from "@wolfpack/protocol";

export interface SkillFields {
  description: string;
  /** The text under the frontmatter, without the blank lines that separate them; line endings as `\n` (a text box normalizes them). */
  body: string;
  /** `disable-model-invocation: true`. */
  typedOnly: boolean;
}

const PARTS = /^(---\r?\n)([\s\S]*?)(\r?\n---[^\r\n]*(?:\r?\n|$))((?:\r?\n)*)([\s\S]*)$/;
/** A value that starts like this is YAML syntax unless it is quoted. */
const SYNTAX = /^[>|[{&*!]/;
const lf = (s: string): string => s.replace(/\r\n/g, "\n");
const quoteOf = (raw: string): string => (/^["']/.test(raw) ? raw[0]! : "");

/** The editable fields, or null when the frontmatter cannot be rewritten safely (the editor then shows the raw text). */
export function readSkillFields(text: string): SkillFields | null {
  const m = PARTS.exec(text);
  // The protocol ends the block at the first line that starts with `---`; anything but space after it is not ours to split.
  if (!m || m[3]!.trim() !== "---") return null;
  const lines = m[2]!.split(/\r?\n/);
  const at = lines.flatMap((l, i) => (/^description:/.test(l) ? [i] : []));
  if (at.length !== 1 || lines.filter((l) => /^name:/.test(l)).length > 1) return null;
  // As validateSkillText refuses it: a name or description is one line, and blank lines do not end it.
  const goesOn = (i: number): boolean => /^\s+\S/.test(lines.slice(i + 1).find((l) => l.trim()) ?? "");
  if (lines.some((l, i) => /^(name|description|disable-model-invocation):/.test(l) && (goesOn(i) || /^(name|description):\s*[>|]/.test(l)))) return null;
  const raw = lines[at[0]!]!.slice("description:".length).trim();
  // Flow collections, anchors and tags; a quoted value that does not close, or carries escapes.
  if (SYNTAX.test(raw)) return null;
  const q = quoteOf(raw);
  if (q && (raw.length < 2 || !raw.endsWith(q) || raw.slice(1, -1).includes(q) || raw.includes("\\"))) return null;
  return { description: parseSkillFrontmatter(text).description ?? "", body: lf(m[5]!), typedOnly: isTypedOnlySkill(text) };
}

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();

function descriptionLine(value: string, quote: string): string {
  const v = oneLine(value);
  // A value that is itself wrapped in quotes would lose them on the next read: wrap it in the other kind.
  const wrap = /^(["']).*\1$/.test(v) ? (v[0] === '"' ? "'" : '"') : SYNTAX.test(v) ? (v.includes('"') ? "'" : '"') : "";
  const q = quote && !v.includes(quote) ? quote : wrap;
  return `description: ${q}${v}${q}`;
}

const TYPED_LINE = "disable-model-invocation: true";

/** The frontmatter block with the typed-only key written, or its lines removed. */
function setTypedOnly(block: string, on: boolean, eol: string): string {
  // Switching off drops the whole line, its comment too. Only a line that ends the block takes the line break before it.
  if (!on) return block.replace(/(?:\r?\n)?^disable-model-invocation:[^\r\n]*(?![\s\S])|^disable-model-invocation:[^\r\n]*\r?\n/gm, "");
  const line = /^disable-model-invocation:[^\r\n]*?([ \t]+#[^\r\n]*)?$/m;
  // `$` does not match before `\r`, so match on `\n` endings and put the block's own back.
  const flat = lf(block);
  if (!line.test(flat)) return `${block}${eol}${TYPED_LINE}`;
  return flat.replace(new RegExp(line, "gm"), (_, comment = "") => TYPED_LINE + comment).replace(/\n/g, eol);
}

/** `text` with the fields applied. Call only when `readSkillFields(text)` is not null. */
export function writeSkillFields(text: string, next: SkillFields): string {
  const m = PARTS.exec(text)!;
  const was = readSkillFields(text)!;
  const [, open, block, close, gap, body] = m as unknown as string[];
  const eol = open!.endsWith("\r\n") ? "\r\n" : "\n";
  const described =
    next.description === was.description
      ? block!
      : block!.replace(/^description:[^\r\n]*/m, (line) => descriptionLine(next.description, quoteOf(line.slice("description:".length).trim())));
  const head = next.typedOnly === was.typedOnly ? described : setTypedOnly(described, next.typedOnly, eol);
  if (next.body === was.body) return open + head + close + gap + body;
  // A file that ended at the closing `---` needs a line break before new instructions.
  const sep = next.body && !close!.endsWith("\n") ? eol + eol : "";
  return open + head + close + sep + gap + next.body.replace(/\n/g, eol);
}

export function newSkillText(id: string, fields: SkillFields): string {
  const body = fields.body && !fields.body.endsWith("\n") ? `${fields.body}\n` : fields.body;
  const typed = fields.typedOnly ? `\n${TYPED_LINE}` : "";
  return `---\nname: ${id}\n${descriptionLine(fields.description, "")}${typed}\n---\n\n${body}`;
}

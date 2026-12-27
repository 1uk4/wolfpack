/**
 * The skill shape (work-wolfpack-1bFhZVj), shared by a wolf's own skills and the pack-wide store. A skill is a folder
 * holding `SKILL.md`: frontmatter (`name`, `description`) and a body. The text is stored verbatim.
 */
import { z } from "zod";

/** The cap on a SKILL.md written through the API, in UTF-8 bytes. */
export const SKILL_MAX_BYTES = 64 * 1024;

/** A skill id is its folder name. */
export const SkillIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, "must be a slug: a-z, 0-9 and -, at most 48 characters");

/** A read also takes the name of a folder that is not a slug, to show it read-only: one path segment, never `.` or `..`. */
export const SkillReadIdSchema = z.string().regex(/^(?!\.{1,2}$)[^/\\\0]+$/, "must be a folder name");

export const SkillViewSummarySchema = z.object({
  /** The folder name. Writable skills match SkillIdSchema. */
  id: z.string().min(1),
  name: z.string(),
  description: z.string(),
  source: z.enum(["wolf", "pack"]),
  etag: z.string(),
  /**
   * Listed but not the one in use: a pack skill hidden by the wolf's own of the same id or name, or by a pack skill of
   * the same name with an earlier id; or an own symlinked folder (not loaded) whose pack namesake is in use.
   */
  overridden: z.literal(true).optional(),
  /** wolfd never loads this one: an own symlinked folder, or a SKILL.md over the size cap. An older wolfd leaves it out. */
  notLoaded: z.literal(true).optional(),
  /** Present when the folder name is not a valid id, or it or SKILL.md or the skills root is a symlink: the API cannot change it. */
  readOnly: z.literal(true).optional(),
  /** `disable-model-invocation: true`: not in the prompt's skills index, run only by `/<skill>`. An older wolfd leaves it out. */
  typedOnly: z.literal(true).optional(),
});
export type SkillViewSummary = z.infer<typeof SkillViewSummarySchema>;

export const SkillViewSchema = SkillViewSummarySchema.extend({ text: z.string() });
export type SkillView = z.infer<typeof SkillViewSchema>;

export const ListSkillsResponseSchema = z.object({ skills: z.array(SkillViewSummarySchema) });
export const PutSkillBodySchema = z.object({ text: z.string() });
export const DeleteSkillResponseSchema = z.object({ deleted: SkillIdSchema });

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

/** The `key: value` lines of a leading `---` block, one line each, surrounding quotes dropped. */
export function parseSkillFrontmatter(text: string): Record<string, string> {
  const m = FRONTMATTER.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]!] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** Whether only a typed `/<skill>` may start it: the standard `disable-model-invocation: true` key, in any case, a trailing comment allowed. */
export function isTypedOnlySkill(text: string): boolean {
  const value = parseSkillFrontmatter(text)
    ["disable-model-invocation"]?.replace(/\s+#.*$/, "")
    .replace(/^(["'])(.*)\1$/, "$2");
  return value?.toLowerCase() === "true";
}

export type SkillCheck = { ok: true; name: string; description: string } | { ok: false; reason: "invalid" | "too_large"; message: string };

/** May `text` be written as the SKILL.md of skill `id`? */
export function validateSkillText(id: string, text: string): SkillCheck {
  const no = (message: string, reason: "invalid" | "too_large" = "invalid"): SkillCheck => ({ ok: false, reason, message });
  if (new TextEncoder().encode(text).length > SKILL_MAX_BYTES) return no(`skill text is over ${SKILL_MAX_BYTES} bytes`, "too_large");
  const block = FRONTMATTER.exec(text)?.[1];
  if (block === undefined) return no("SKILL.md must start with a --- frontmatter block");
  const lines = block.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (!kv) continue;
    if (/^[>|][-+0-9]*(\s+#.*)?$/.test(kv[2]!.trim())) return no(`${kv[1]} must be on one line: block scalars (> or |) are not supported`);
    // Blank lines do not end a YAML value: the next line with text decides.
    if (/^\s+\S/.test(lines.slice(i + 1).find((l) => l.trim()) ?? "")) return no(`${kv[1]} must be on one line`);
  }
  const fm = parseSkillFrontmatter(text);
  if (!fm.description) return no("the frontmatter needs a description");
  return { ok: true, name: fm.name || id, description: fm.description };
}

/** `/<skill> ...` typed by the owner: the skill's current text, read from disk at send time, as a block for the model. */
import { existsSync, lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import { skillBlock } from "@wolfpack/engine/notices/skill-block.js";
import { SKILL_MAX_BYTES } from "@wolfpack/protocol";
import { effectiveSkills, packSkillsCacheDir, readRegularFile, type EffectiveSkill } from "./context.js";

const COMMAND = /^\/([^\s/]+)(?=\s|$)/;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

function find(skills: readonly EffectiveSkill[], word: string): EffectiveSkill | undefined {
  const lower = word.toLowerCase();
  return (
    skills.find((s) => s.id === word) ??
    skills.find((s) => s.name === word) ??
    skills.find((s) => s.name.toLowerCase() === lower) ??
    skills.find((s) => s.id.toLowerCase() === lower)
  );
}

const failed = (word: string) => `Skill /${word} could not be loaded (unreadable or over the size limit).\n\n`;

const readable = (path: string) => {
  if (statSync(path).size > SKILL_MAX_BYTES) throw new Error("over the size limit");
  return readRegularFile(path);
};

/** For a word no listed skill answers to: nothing, or why the skill folder of that id is not listed. */
function unlisted(den: string, id: string): string {
  if (id === "." || id === "..") return "";
  const own = join(den, "skills", id);
  // The pack's first: an own folder that is not listed here is broken or a link, and a pack skill of its id would be.
  const path = [join(packSkillsCacheDir(den), id), own].map((dir) => join(dir, "SKILL.md")).find((p) => existsSync(p));
  if (!path) return "";
  try {
    readable(path);
  } catch {
    return failed(id);
  }
  if (path === join(own, "SKILL.md") && lstatSync(own).isSymbolicLink())
    return `Skill /${id} was not loaded: its folder in skills/ is a symbolic link, which is not followed.\n\n`;
  // Readable but not listed: a pack skill that another skill's name hides (effectiveSkills).
  return `Skill /${id} is hidden by another skill with the same name, so it was not loaded.\n\n`;
}

function section(den: string, skills: readonly EffectiveSkill[], word: string): string {
  const skill = find(skills, word);
  if (!skill) return unlisted(den, word);
  try {
    const body = readable(skill.path).replace(FRONTMATTER, "").trim();
    return `The owner invoked the skill "${skill.name}" (${skill.source} skill, ${skill.path}) for this message with /${word}. Follow it.\n\n${body}\n\n--- end of skill "${skill.name}"; the owner's message follows ---\n\n`;
  } catch {
    return failed(word);
  }
}

/** The block for the skills these typed messages invoke, each once; "" when none does. */
export function invokedSkills(den: string, typed: readonly string[], preface = ""): string {
  const words = typed.flatMap((t) => COMMAND.exec(t)?.[1] ?? []);
  if (words.length === 0) return skillBlock(preface);
  const skills = effectiveSkills(den);
  return skillBlock(preface + [...new Set(words.map((w) => section(den, skills, w)))].join(""));
}

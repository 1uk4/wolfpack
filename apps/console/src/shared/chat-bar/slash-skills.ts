// The data behind the chat field's "/" list: the skills wolfd would load for a wolf, and the text a pick inserts.
import { hashRoute } from "../manifest";
import { loadOf } from "../query/hooks";
import { useWolfSkills, type SkillRow } from "../query/wolf-skills-hooks";
import type { TriggerItem } from "./trigger-menu/trigger";

export type SlashSkills =
  /** The menu is closed, or there is no wolf: nothing asked. */
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "empty"; message: string; link: { label: string; href: string } }
  | { status: "ready"; items: TriggerItem[] };

/** What `/word` may hold (wolfd context/skill-command.ts). */
const TYPEABLE = /^[^\s/]+$/;

/** The skill wolfd runs for `/word`: the matching order of `find` in context/skill-command.ts. */
function resolve(skills: readonly SkillRow[], word: string): SkillRow | undefined {
  const lower = word.toLowerCase();
  return (
    skills.find((s) => s.id === word) ??
    skills.find((s) => s.name === word) ??
    skills.find((s) => s.name.toLowerCase() === lower) ??
    skills.find((s) => s.id.toLowerCase() === lower)
  );
}

/** The name, else the folder id; nothing when neither can be typed or both reach another skill. */
const wordFor = (skills: readonly SkillRow[], skill: SkillRow): string | undefined =>
  [skill.name, skill.id].find((w) => TYPEABLE.test(w) && resolve(skills, w) === skill);

function toItems(loaded: readonly SkillRow[]): TriggerItem[] {
  return loaded.flatMap((r) => {
    const word = wordFor(loaded, r);
    if (!word) return [];
    const item = { id: `${r.source}/${r.id}`, label: r.name };
    if (word === r.name) return [{ ...item, description: r.description }];
    // The row shows the other word, which the menu also matches.
    return [{ ...item, insert: word, description: [`/${word}`, r.description].filter(Boolean).join(" · ") }];
  });
}

/** `open`: the menu is up; the list is read then, and kept. */
export function useSlashSkills(wolf: string | null, open: boolean): SlashSkills {
  const asked = open ? wolf : null;
  const load = loadOf(useWolfSkills(asked), !asked);
  if (load.status === "error") return { status: "error" };
  if (load.status !== "ready") return { status: load.status };
  // The wolf's list marks the rows wolfd does not load: a hidden copy (`overridden`), or one it never loads (`notLoaded`).
  const items = toItems(load.data.filter((r) => !r.overridden && !r.notLoaded));
  if (items.length > 0 || !wolf) return { status: "ready", items };
  return {
    status: "empty",
    message: `${wolf} has no skills.`,
    link: { label: "Add one in Settings", href: hashRoute("/settings", { page: "skills", wolf }) },
  };
}

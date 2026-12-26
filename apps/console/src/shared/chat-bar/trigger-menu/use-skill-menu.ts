// `/` as the first character: the skills of the thread's wolf, which wolfd loads for an owner's `/<skill>` on any thread. Read only while it is typed.
import { createElement, type ReactNode } from "react";
import { useSlashSkills, type SlashSkills } from "../slash-skills";
import { findTrigger, type TriggerItem } from "./trigger";
import type { ComposerMenu, TriggerField } from "./use-composer-triggers";
import { useTriggerMenu } from "./use-trigger-menu";

const rule = { char: "/", at: "start" } as const;

/** What stands where no row matches. */
function note(skills: SlashSkills): ReactNode {
  if (skills.status === "error") return "Skills can't be loaded right now.";
  if (skills.status === "ready") return "No skill matches.";
  if (skills.status !== "empty") return "Loading skills…";
  return createElement(
    "span",
    null,
    `${skills.message} `,
    createElement("a", { href: skills.link.href, className: "inline-flex min-h-11 items-center underline md:min-h-9" }, skills.link.label),
  );
}

export function useSkillMenu(target: { wolf: string }, field: TriggerField): ComposerMenu {
  const skills = useSlashSkills(target.wolf, findTrigger(field.text, field.caret, rule) !== null);
  const state = useTriggerMenu<TriggerItem>({ ...field, rule, items: skills.status === "ready" ? skills.items : [] });
  return { state, label: "Skills", empty: note(skills) };
}

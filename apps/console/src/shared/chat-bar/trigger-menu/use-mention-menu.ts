// `@`: the other wolves, on a wolf's home thread only (message_wolf works from there alone). A pick is plain text: the wolf reads it and drafts the message.
import { useMemo } from "react";
import { wolvesByActivity } from "../../thread/chat-bar";
import { useWolfNames } from "../../wolf-names";
import { useAttachedThread } from "../attached-thread";
import type { ComposerMenu, TriggerField } from "./composer-menu";
import { useTriggerMenu } from "./use-trigger-menu";

export function useMentionMenu(target: { wolf: string; threadId: string }, field: TriggerField): ComposerMenu {
  const api = useAttachedThread()!;
  const names = useWolfNames().data;
  const home = api.threads[target.wolf]?.find((t) => t.id === target.threadId)?.kind === "home";
  const items = useMemo(() => {
    // The switcher's order; a wolf it does not know yet goes last.
    const order = wolvesByActivity(api.wolves, api.threads);
    const rank = (name: string) => (order.indexOf(name) + 1 || order.length + 1) - 1;
    return (names ?? [])
      .filter((n) => n !== target.wolf)
      .sort((a, b) => rank(a) - rank(b))
      .map((name) => ({ id: name, label: name, ...(api.wolves.find((w) => w.name === name)?.status === "offline" ? { description: "offline" } : {}) }));
  }, [names, api.wolves, api.threads, target.wolf]);
  const state = useTriggerMenu({
    ...field,
    // Anywhere else, and until the names are read, there is no caret to find a trigger at: `@` is plain text.
    caret: home && names ? field.caret : 0,
    rule: { char: "@", at: "word" },
    items,
  });
  return { state, label: "Wolves", empty: items.length ? "No wolf matches." : "No other wolves yet." };
}

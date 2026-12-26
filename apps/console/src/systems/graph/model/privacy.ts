/**
 * Private view (work-wolfpack-xH0rRtw): one pure set of helpers shared by the node cards, the overlay hover/pin cards, the activity feed
 * and the canvas label pass. When `priv` is true personal text (titles, summaries, section/domain names) is removed entirely (no dots, no placeholder); the structure
 * (kind, stage, wolf names, counts) stays so the graph still reads as a picture of what the pack is doing.
 */
/** The text, or nothing (empty string) when private. Empty text stays empty. */
export function redact(text: string, priv: boolean): string;
export function redact(text: string | undefined, priv: boolean): string | undefined;
export function redact(text: string | undefined, priv: boolean): string | undefined {
  return priv && text ? "" : text;
}

/** Canvas label lines: when private, no lines at all. */
export function redactLines(lines: string[], priv: boolean): string[] {
  return priv ? [] : lines;
}

interface CardLinkLike {
  id: string;
  label: string;
}
interface CardLike {
  title: string;
  summary?: string;
  domain?: { name: string; label: string };
  section?: { id: string; label: string };
  parent: CardLinkLike | null;
  dependencies: CardLinkLike[];
  openHref?: string;
}

/** A node detail card with every personal string removed (title empty; summary, domain, section and links dropped) and the "Open" link dropped (it would open the real page). */
export function redactCard<T extends CardLike>(card: T, priv: boolean): T {
  if (!priv) return card;
  return {
    ...card,
    title: "",
    summary: undefined,
    domain: undefined,
    section: undefined,
    parent: null,
    dependencies: [],
    openHref: undefined,
  };
}

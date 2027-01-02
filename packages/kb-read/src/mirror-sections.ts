import { STOP } from "./mirror-rank.js";
import type { DigestSection } from "./mirror.js";

interface SectionRef {
  domain: string;
  sec: DigestSection;
  parent: string | undefined;
}

const SUGGESTIONS = 5;
const TOP_LEVEL = 10;
const CANDIDATES = 10;
const FOLDED = /\(includes \d+ sub-sections: (.*?)(?:, …)?\)\s*$/;

export const tidy = (t: string): string => t.trim().replace(/\s+/g, " ");
const fold = (t: string): string => tidy(t).toLowerCase();
const words = (t: string): string[] =>
  fold(t)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);

export function flattenSections(domain: string, sections: readonly DigestSection[], parent?: string): SectionRef[] {
  return sections.flatMap((sec) => [{ domain, sec, parent }, ...flattenSections(domain, sec.children, tidy(sec.title))]);
}

export function sectionTitles(sections: readonly DigestSection[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const { sec } of flattenSections("", sections)) for (const id of sec.entryIds) if (!titles.has(id)) titles.set(id, tidy(sec.title));
  return titles;
}

export function sectionEntryIds(sec: DigestSection): Set<string> {
  return new Set(flattenSections("", [sec]).flatMap((r) => r.sec.entryIds));
}

const describe = ({ domain, sec, parent }: SectionRef): string =>
  `- ${tidy(sec.title)} (${parent === undefined ? "top level" : `in ${parent}`}, ${domain}, ${sec.sectionId})`;

const foldedNames = (sec: DigestSection): string => fold(FOLDED.exec(sec.summary)?.[1] ?? "");

function closest(name: string, refs: readonly SectionRef[]): SectionRef[] {
  const asked = new Set(words(name).filter((w) => !STOP.has(w)));
  const wanted = fold(name);
  const likeness = (title: string) => words(title).filter((w) => asked.has(w)).length + (title.includes(wanted) || wanted.includes(title) ? 1 : 0);
  return refs
    .map((ref) => {
      const names = [fold(ref.sec.title), ...foldedNames(ref.sec).split(", ")].filter(Boolean);
      return { ref, score: Math.max(...names.map(likeness)) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SUGGESTIONS)
    .map((x) => x.ref);
}

function ambiguous(name: string, matches: readonly SectionRef[]): string {
  const more = matches.length - CANDIDATES;
  return [
    `More than one section matches "${tidy(name)}"; nothing was searched. Use an id:`,
    ...matches.slice(0, CANDIDATES).map(describe),
    ...(more > 0 ? [`and ${more} more`] : []),
  ].join("\n");
}

export function resolveSection(name: string, refs: readonly SectionRef[]): { found?: SectionRef; note?: string } {
  const wanted = fold(name);
  let matches = refs.filter((r) => r.sec.sectionId === tidy(name));
  if (!matches.length) matches = refs.filter((r) => fold(r.sec.title) === wanted);
  const partial = !matches.length;
  if (partial) matches = refs.filter((r) => fold(r.sec.title).includes(wanted));
  const folded = !matches.length;
  if (folded) matches = refs.filter((r) => `, ${foldedNames(r.sec)}, `.includes(`, ${wanted}, `));
  if (!matches.length) matches = refs.filter((r) => foldedNames(r.sec).includes(wanted));
  const [found, ...others] = matches;
  if (found && !others.length) {
    if (!partial) return { found };
    const part = folded ? `: "${tidy(name)}" is part of that section` : "";
    return {
      found,
      note: `Searched section "${tidy(found.sec.title)}" (${found.domain}, ${found.sec.sectionId})${part}.`,
    };
  }
  if (found) return { note: ambiguous(name, matches) };
  const near = closest(name, refs);
  const shown = near.length ? near : refs.filter((r) => r.parent === undefined).slice(0, TOP_LEVEL);
  return {
    note: [`No section "${tidy(name)}". ${near.length ? "Closest sections" : "Top-level sections"}:`, ...shown.map(describe)].join("\n"),
  };
}

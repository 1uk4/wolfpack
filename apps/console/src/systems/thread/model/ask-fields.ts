// Pure rules of the ask sheet's in-place answers (ported from the old ask-reply.ts / ask-answers.ts, same behaviour).
import type { CardField, CardFieldAnswer } from "@wolfpack/protocol";
import type { CardDraft } from "./thread-cards";

type Loose = { value?: unknown; other?: unknown };
const loose = (a: CardFieldAnswer | undefined): Loose | undefined => a as unknown as Loose | undefined;

/** The short question label shown in "Replying to: …": markdown stripped (links keep their text, images go), one line, cut at 40. */
export const replyLabel = (f: { label: string }): string => {
  const t = f.label
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/[*_`#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > 40 ? `${t.slice(0, 39)}…` : t;
};

/** A multi answer split into its option picks and its custom entries. */
export function multiParts(a: CardFieldAnswer | undefined): { picked: string[]; custom: string[] } {
  const cur = loose(a);
  const custom = Array.isArray(cur?.other) ? (cur.other as string[]) : [];
  const picked = Array.isArray(cur?.value) ? (cur.value as string[]).filter((v) => !custom.includes(v)) : [];
  return { picked, custom };
}

/** Text still sitting in an inline composer counts as the answer: free answers with it, single picks Other, multi gains a custom entry. */
export function applyTyped(fields: readonly CardField[], draft: CardDraft, typed: Record<string, string>): CardDraft {
  let out = draft;
  for (const f of fields) {
    const text = (typed[f.id] ?? "").trim();
    if (text === "") continue;
    let a: CardFieldAnswer | undefined;
    if (f.kind === "free-text") a = { value: text };
    else if (f.kind === "single" && f.allowOther !== false) a = { value: text, other: true } as CardFieldAnswer;
    else if (f.kind === "multi" && f.allowOther === true) {
      const { picked, custom } = multiParts(draft[f.id]);
      const others = custom.includes(text) ? custom : [...custom, text];
      a = { value: [...picked, ...others], other: others } as unknown as CardFieldAnswer;
    }
    if (!a) continue;
    if (out === draft) out = { ...draft };
    out[f.id] = a;
  }
  return out;
}

/** Does a kept answer still fit its field (kind unchanged, option still there, number in range)? */
function fits(f: CardField, a: CardFieldAnswer): boolean {
  const v = loose(a);
  if (!v) return false;
  const hasImages = ((a as { attachments?: string[] }).attachments?.length ?? 0) > 0;
  if (
    hasImages &&
    (v.value === "" || (Array.isArray(v.value) && v.value.length === 0)) &&
    (f.kind === "free-text" || f.kind === "single" || f.kind === "multi")
  )
    return true;
  switch (f.kind) {
    case "free-text":
      return typeof v.value === "string";
    case "confirm":
      return typeof v.value === "boolean";
    case "slider":
      return typeof v.value === "number" && v.value >= f.min && v.value <= f.max;
    case "single":
      return typeof v.value === "string" && (v.other === true || f.options.some((o) => o.value === v.value));
    case "multi": {
      const other = Array.isArray(v.other) ? (v.other as string[]) : [];
      return (
        Array.isArray(v.value) && (v.value as unknown[]).every((x) => typeof x === "string" && (f.options.some((o) => o.value === x) || other.includes(x)))
      );
    }
    default:
      return false;
  }
}

/** The local draft after the card arrived again (a refetch or an ask_revise): answers whose question left or no longer fits go; bound text the server holds wins; saved page answers fill gaps. */
export function reconcile(pc: { card: { fields: CardField[] }; pageAnswers?: unknown; draft?: unknown }, local: CardDraft): CardDraft {
  const out: CardDraft = {};
  for (const f of pc.card.fields) if (local[f.id] && fits(f, local[f.id]!)) out[f.id] = local[f.id]!;
  const server = { ...((pc.pageAnswers ?? {}) as CardDraft), ...((pc.draft ?? {}) as CardDraft) };
  const bound = (pc.draft ?? {}) as CardDraft;
  for (const f of pc.card.fields) {
    const s = server[f.id];
    if (s && (!out[f.id] || bound[f.id])) out[f.id] = s;
  }
  return out;
}

/** The sheet's per-question local state after a revised card arrived: everything keyed by a question that left goes. */
export function pruneLocal<F>(
  ids: readonly string[],
  s: {
    typed: Record<string, string>;
    answering: string | null;
    skippedIds: ReadonlySet<string>;
    inlineError: Record<string, string>;
    files: ReadonlyMap<string, F>;
  },
): { typed: Record<string, string>; answering: string | null; skippedIds: Set<string>; inlineError: Record<string, string>; files: Map<string, F> } {
  const keep = new Set(ids);
  const rec = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k)));
  return {
    typed: rec(s.typed),
    answering: s.answering !== null && keep.has(s.answering) ? s.answering : null,
    skippedIds: new Set([...s.skippedIds].filter((k) => keep.has(k))),
    inlineError: rec(s.inlineError),
    files: new Map([...s.files].filter(([k]) => keep.has(k))),
  };
}

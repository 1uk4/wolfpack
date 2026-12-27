// The header git row's text rules. Pure.

/** Names longer than this get their middle elided (the full name stays in the title). */
export const NAME_MAX = 56;

/** `base → branch`; a main checkout has no base. */
export function gitTreeLabel(g: { base?: string | undefined; branch: string }): string {
  return g.base ? `${g.base} → ${g.branch}` : g.branch;
}

/** Elide the middle of a long name: `feat/abc…ents-x`. Short names pass through. */
export function middleTruncate(name: string, max = NAME_MAX): string {
  if (name.length <= max) return name;
  if (max < 2) return "…";
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${name.slice(0, head)}…${name.slice(name.length - (keep - head))}`;
}

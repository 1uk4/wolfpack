/** A token count for a chip: 999, 1.5k, 38k, 1.2M. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const k = Math.round((n / 1000) * 10) / 10;
  if (k < 1000) return `${k}k`;
  return `${Math.round((n / 1_000_000) * 10) / 10}M`;
}

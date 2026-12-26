/** Cosine similarity of two plain vectors; 0 when either has no length. Used by the rebuild commit to place orphans. */
export function cosine(a: number[], b: number[]): number {
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  const na = Math.sqrt(aa),
    nb = Math.sqrt(bb);
  return na === 0 || nb === 0 ? 0 : ab / (na * nb);
}

/** The viewer kinds a "viewer.reader" component serves: a static `readerKinds` list, else its single `readerKind`. */
export function readerKindsOf(reader: unknown): string[] {
  const r = reader as { readerKinds?: readonly string[]; readerKind?: string } | undefined | null;
  if (!r) return [];
  if (r.readerKinds) return [...r.readerKinds];
  return r.readerKind ? [r.readerKind] : [];
}

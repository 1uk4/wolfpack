/** Workspace glyphs replace their node: the lucide icon stands where the disc would, so the disc is skipped (work-wolfpack-LRhR3IS). */
export type WorkspaceGlyph = { node: string; icon: "git-branch" | "folder"; color: string };

/** Ids whose disc is not drawn because a glyph stands in for it. */
export const glyphNodeIds = (glyphs: readonly WorkspaceGlyph[] | undefined): Set<string> => new Set((glyphs ?? []).map((g) => g.node));

/** Where to draw the 24 x 24 glyph box: centred on the node, about the disc's diameter, never under 18 screen px. */
export const glyphPlacement = (n: { x: number; y: number }, radius: number, k: number): { size: number; scale: number; tx: number; ty: number } => {
  const size = Math.max(radius * 2, 18 / k);
  const scale = size / 24;
  return { size, scale, tx: n.x - 12 * scale, ty: n.y - 12 * scale };
};

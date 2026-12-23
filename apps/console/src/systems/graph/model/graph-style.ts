/** Graph paint tokens, copied from the old console (graph-view.tsx): edge from --ring, label from --muted-foreground, hover text from --foreground. */
export const GRAPH_COLOR_TOKENS = { node: "--primary", edge: "--ring", label: "--muted-foreground", hoverText: "--foreground" } as const;

/** Edge stroke in world units: the setting is screen px, divided by zoom. No hairline floor, as in the old console. */
export function edgeStrokeWidth(edgeWidth: number, k: number): number {
  return edgeWidth / k;
}

/** A subagent dot's colour: its workspace bubble's colour (the canvas group `ws:<workspace>`), else its wolf's. Work-wolfpack-2s41pEm. */
export function subagentDotColor(workspace: string | undefined, groups: readonly { id: string; color: string }[], wolfColor: string): string {
  if (!workspace) return wolfColor;
  return groups.find((g) => g.id === `ws:${workspace}`)?.color ?? wolfColor;
}

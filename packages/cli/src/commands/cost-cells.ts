/** The three cost cells (API, subscription · est., other) for a usage row. A row whose priced calls all cost nothing is local: "local · free", no dollars. */
export function costCells(m: { calls: number; unpriced: number; apiUsd: number; notionalUsd: number; otherUsd: number }): [string, string, string] {
  const usd = (v: number): string => `$${v.toFixed(2)}`;
  if (m.apiUsd + m.notionalUsd + m.otherUsd === 0 && m.calls > m.unpriced) return ["local · free", "-", "-"];
  return [usd(m.apiUsd), usd(m.notionalUsd), usd(m.otherUsd)];
}

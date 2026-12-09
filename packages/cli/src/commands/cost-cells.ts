/** The three cost cells (API, subscription · est., other) for a usage row. A row whose priced calls all cost nothing is local: "local · free", no dollars. An older hub sends no split: "-" in each cell. */
export function costCells(m: { calls: number; unpriced: number; apiUsd?: number; notionalUsd?: number; otherUsd?: number }): [string, string, string] {
  const usd = (v: number | undefined): string => (v === undefined ? "-" : `$${v.toFixed(2)}`);
  if (m.apiUsd === undefined && m.notionalUsd === undefined && m.otherUsd === undefined) return ["-", "-", "-"];
  if ((m.apiUsd ?? 0) + (m.notionalUsd ?? 0) + (m.otherUsd ?? 0) === 0 && m.calls > m.unpriced) return ["local · free", "-", "-"];
  return [usd(m.apiUsd), usd(m.notionalUsd), usd(m.otherUsd)];
}

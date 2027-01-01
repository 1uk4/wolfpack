// Billing tags for money figures. API = real price paid; plug-in = estimated (notional); local = free. Kinds are never summed.
export interface CostMeasures {
  apiUsd: number;
  notionalUsd: number;
  otherUsd?: number;
  calls: number;
}

export const usd = (n: number) => {
  const digits = n >= 100 ? 0 : 2;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

/** The tagged parts, in a fixed order. `other` is spend of a provider whose billing is unknown. */
export function costParts(m: CostMeasures): string[] {
  const other = m.otherUsd ?? 0;
  const parts: string[] = [];
  if (m.apiUsd > 0) parts.push(`${usd(m.apiUsd)} API`);
  if (m.notionalUsd > 0) parts.push(`${usd(m.notionalUsd)} plug-in · est.`);
  if (other > 0) parts.push(`${usd(other)} other`);
  if (parts.length === 0 && m.calls > 0) parts.push("local · free");
  return parts;
}

/** `Cost $4.10 API · $12.30 plug-in · est.`; `label: false` drops the leading "Cost" (for a column that already says it). */
export function costText(m: CostMeasures, opts: { label?: boolean } = {}): string {
  const body = costParts(m).join(" · ") || "—";
  return opts.label === false ? body : `Cost ${body}`;
}

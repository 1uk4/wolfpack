// Billing tags for money figures. API = real price paid; subscription = estimated (notional); local = free. Kinds are never summed.
export interface CostMeasures {
  apiUsd: number;
  notionalUsd: number;
  otherUsd?: number;
  calls: number;
}

const usd = (n: number) => `$${n.toFixed(n >= 100 ? 0 : 2)}`;

/** The tagged parts, in a fixed order. Other billing (unknown providers) is real spend, so it reads as API. */
export function costParts(m: CostMeasures): string[] {
  const api = m.apiUsd + (m.otherUsd ?? 0);
  const parts: string[] = [];
  if (api > 0) parts.push(`${usd(api)} API`);
  if (m.notionalUsd > 0) parts.push(`${usd(m.notionalUsd)} subscription · est.`);
  if (parts.length === 0 && m.calls > 0) parts.push("local · free");
  return parts;
}

/** `Cost $4.10 API · $12.30 subscription · est.`; `label: false` drops the leading "Cost" (for a column that already says it). */
export function costText(m: CostMeasures, opts: { label?: boolean } = {}): string {
  const body = costParts(m).join(" · ") || "—";
  return opts.label === false ? body : `Cost ${body}`;
}

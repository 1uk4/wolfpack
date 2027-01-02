const AT = [0, 0.5, 0.9, 0.99, 1];

export function curve(u, values, bend) {
  const s = AT.findIndex((at, i) => i && u <= at);
  const t = (u - AT[s - 1]) / (AT[s] - AT[s - 1]);
  return values[s - 1] + (values[s] - values[s - 1]) * t ** bend;
}

export function percentiles(name, values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return { [`${name}P50`]: at(0.5), [`${name}P90`]: at(0.9), [`${name}P99`]: at(0.99), [`${name}Max`]: sorted.at(-1) };
}

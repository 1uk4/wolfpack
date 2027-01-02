export function wholeNumber(option, value, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${option} takes a whole number from ${min} to ${max}, not "${value}"`);
  return n;
}

/** Colour helper: off when NO_COLOR is set to a non-empty value or stdout is not a TTY. Read at call time. */
const on = (): boolean => process.stdout.isTTY === true && !(process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "");
const paint =
  (code: number) =>
  (s: string): string =>
    on() ? `\x1b[${code}m${s}\x1b[0m` : s;

export const c = { bold: paint(1), dim: paint(2), green: paint(32), red: paint(31), yellow: paint(33), cyan: paint(36) };

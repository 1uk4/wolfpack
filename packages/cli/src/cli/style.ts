/**
 * The one colour helper. Colour is off when NO_COLOR is set to any non-empty value (https://no-color.org)
 * or stdout is not a TTY. The environment is read at call time, so tests and pipes behave.
 */

export interface Style {
  bold: (s: string) => string;
  dim: (s: string) => string;
  green: (s: string) => string;
  red: (s: string) => string;
  yellow: (s: string) => string;
  cyan: (s: string) => string;
}

export function makeStyle(env: Record<string, string | undefined>, isTTY: boolean): Style {
  const on = () => isTTY && !(env.NO_COLOR !== undefined && env.NO_COLOR !== "");
  const paint = (code: number) => (s: string) => (on() ? `\x1b[${code}m${s}\x1b[0m` : s);
  return { bold: paint(1), dim: paint(2), green: paint(32), red: paint(31), yellow: paint(33), cyan: paint(36) };
}

const live = (): Style => makeStyle(process.env, process.stdout.isTTY === true);

/** The process-wide style: decides per call from the live environment. */
export const c: Style = {
  bold: (s) => live().bold(s),
  dim: (s) => live().dim(s),
  green: (s) => live().green(s),
  red: (s) => live().red(s),
  yellow: (s) => live().yellow(s),
  cyan: (s) => live().cyan(s),
};

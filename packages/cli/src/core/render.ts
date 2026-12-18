/**
 * Terminal rendering helpers — zero dependencies.
 * Ported from legacy/cli/src/render.ts.
 */

import { c } from "../cli/style.js";
export { c } from "../cli/style.js";

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const visibleLen = (s: string) => stripAnsi(s).length;

/** Render a left-aligned table with header row */
export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(visibleLen(h), ...rows.map((r) => visibleLen(r[i] ?? ""))),
  );
  const pad = (s: string, w: number) =>
    s + " ".repeat(Math.max(0, w - visibleLen(s)));
  const line = (cells: string[]) =>
    cells.map((cell, i) => pad(cell ?? "", widths[i]!)).join("  ");
  return [c.bold(line(headers)), ...rows.map((r) => line(r))].join("\n");
}

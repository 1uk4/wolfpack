/**
 * The file behind cards wolfd raises and must raise again after a restart: `{rows}` in the den, readable by its owner only.
 * A file that does not hold only rows is moved aside (never overwritten) and reported; its good rows are kept.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function openRowStore<R>(d: {
  den: string | undefined;
  name: string;
  /** For the error messages. */
  label: string;
  isRow: (r: unknown) => r is R;
  onError: (e: unknown) => void;
}): { rows: R[]; save(rows: readonly R[]): void } {
  const file = d.den ? join(d.den, d.name) : undefined;

  const load = (): R[] => {
    if (!file) return [];
    let rows: R[] = [];
    let problem: string;
    try {
      const list = (JSON.parse(readFileSync(file, "utf8")) as { rows?: unknown } | null)?.rows;
      if (Array.isArray(list)) rows = list.filter(d.isRow);
      if (Array.isArray(list) && rows.length === list.length) return rows;
      problem = "it does not hold a list of rows";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      problem = e instanceof Error ? e.message : String(e);
    }
    const aside = `${file}.bad-${Date.now()}`;
    try {
      renameSync(file, aside);
      d.onError(new Error(`${d.label}: ${file} was moved to ${aside}: ${problem}`));
    } catch (e) {
      d.onError(new Error(`${d.label}: ${file} is unusable (${problem}) and could not be moved aside: ${(e as Error).message}`));
    }
    return rows;
  };

  /** Never throws: what a row stands for has already happened, so a full disk must not undo the row or a notice. */
  const save = (rows: readonly R[]): void => {
    if (!file) return;
    try {
      mkdirSync(d.den!, { recursive: true });
      rmSync(`${file}.tmp`, { force: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ rows }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      d.onError(e);
    }
  };

  const rows = load();
  // The file was moved aside: write its good rows back, or the next restart would lose them.
  if (file && rows.length > 0 && !existsSync(file)) save(rows);
  return { rows, save };
}

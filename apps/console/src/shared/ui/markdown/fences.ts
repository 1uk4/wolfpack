/**
 * Fenced-code scanner shared by the markdown pre-passes (raw-html escape, math delimiters, work-id links).
 * A fence opens with 3+ backticks or tildes (after quote markers, one list marker and indentation); it closes only on a
 * line of the same character, at least as long, with no info string (CommonMark).
 */
const OPENER = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/;
const CLOSER = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})[ \t]*$/;

/** A line-by-line tracker: `step(line)` is true when the line belongs to a fence (opener, body or closer). */
export function fenceTracker(): (line: string) => boolean {
  let open: { ch: string; len: number } | null = null;
  return (line) => {
    if (open) {
      const m = CLOSER.exec(line);
      if (m && m[1]![0] === open.ch && m[1]!.length >= open.len) open = null;
      return true;
    }
    const m = OPENER.exec(line);
    if (!m) return false;
    open = { ch: m[1]![0]!, len: m[1]!.length };
    return true;
  };
}

/** Runs `fn` on each stretch of lines outside fences (joined by newlines); fence lines pass through unchanged. */
export function mapOutsideFences(markdown: string, fn: (run: string) => string): string {
  const inFence = fenceTracker();
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) out.push(fn(run.join("\n")));
    run = [];
  };
  for (const line of markdown.split("\n")) {
    if (inFence(line)) {
      flush();
      out.push(line);
    } else run.push(line);
  }
  flush();
  return out.join("\n");
}

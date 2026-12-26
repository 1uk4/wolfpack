/** Unified diff text → hunks of numbered lines. Pure; no highlighting, the view colours add/del with tokens. */
export interface DiffLine {
  kind: "ctx" | "add" | "del";
  oldNo: number | null;
  newNo: number | null;
  text: string;
}
export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}
export interface ParsedDiff {
  hunks: DiffHunk[];
  added: number;
  removed: number;
  binary: boolean;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(text: string): ParsedDiff {
  const out: ParsedDiff = { hunks: [], added: 0, removed: 0, binary: false };
  let cur: DiffHunk | null = null;
  let o = 0;
  let n = 0;
  for (const raw of text.split("\n")) {
    const m = HUNK.exec(raw);
    if (m) {
      cur = { header: raw, lines: [] };
      out.hunks.push(cur);
      o = Number(m[1]);
      n = Number(m[2]);
      continue;
    }
    if (!cur) {
      if (/^Binary files .* differ$/.test(raw) || raw === "GIT binary patch") out.binary = true;
      continue;
    }
    const c = raw[0];
    if (c === "+") {
      cur.lines.push({ kind: "add", oldNo: null, newNo: n++, text: raw.slice(1) });
      out.added++;
    } else if (c === "-") {
      cur.lines.push({ kind: "del", oldNo: o++, newNo: null, text: raw.slice(1) });
      out.removed++;
    } else if (c === " ") {
      cur.lines.push({ kind: "ctx", oldNo: o++, newNo: n++, text: raw.slice(1) });
    }
    // "\ No newline at end of file" and the trailing empty split are skipped.
  }
  return out;
}

/** The leading whitespace every non-blank line of a hunk shares, so the view can drop it and start the code near the +/− mark. */
export function commonIndent(lines: readonly DiffLine[]): string {
  let prefix: string | null = null;
  for (const l of lines) {
    if (l.text.trim() === "") continue;
    const lead = /^[ \t]*/.exec(l.text)![0];
    if (prefix === null) prefix = lead;
    else {
      let i = 0;
      while (i < prefix.length && i < lead.length && prefix[i] === lead[i]) i++;
      prefix = prefix.slice(0, i);
    }
    if (prefix === "") return "";
  }
  return prefix ?? "";
}

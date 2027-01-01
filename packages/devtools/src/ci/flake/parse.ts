/** Failed tests out of one CI job log. The log is untrusted data: only cleaned, length-capped text leaves this file. */
import { createHash } from "node:crypto";

export interface Failure {
  file: string;
  name: string;
  project: string;
  error: string;
}

// oxlint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)|[PX^_][^\u001b\n]*\u001b\\|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g;
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u{e0000}-\u{e007f}]/gu;

/** One printable line: no terminal escape sequences, control or bidi characters, at most 300 long. */
export const clean = (text: string): string => text.replace(ANSI, "").replace(CONTROL, " ").trim().slice(0, 300);

/** The id a test goes by in the flake log and in PR markers. */
export const testId = (file: string, name: string): string => createHash("sha256").update(`${file}\n${name}`).digest("hex").slice(0, 12);

const TIMESTAMP = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
const VITEST_FAIL = /^\s*FAIL\s+(?:\|([\w-]+)\|\s*|(default|slow|eval|live)\s+)?(\S+\.test\.[cm]?[tj]sx?)(.*)$/;
const VITEST_FILE = /^\s*[✓✗×❯]\s+(?:\|[\w-]+\|\s*|(?:default|slow|eval|live)\s+)?(\S+\.test\.[cm]?[tj]sx?) \(\d+ tests?[^)]*\)\s+(\d+)ms/;
const ERROR_LINE = /^\s*(?:[A-Z]\w*)?Error\b.*:/;
const NODE_AT = /^\s*test at (.+?):\d+:\d+\s*$/;
const NODE_FAIL = /^\s*✖ (.+?) \([\d.]+m?s\)/;

function vitestFailures(lines: string[]): Failure[] {
  const found: Failure[] = [];
  let waiting: Failure[] = []; // vitest prints one error under several FAIL lines when they share it
  for (const line of lines) {
    const m = VITEST_FAIL.exec(line);
    if (m) {
      const [, bar, badge, file = "", rest = ""] = m;
      const name = rest.startsWith(" > ") ? clean(rest.slice(3)) : "(file)";
      const failure = { file, name, project: bar ?? badge ?? "default", error: "" };
      found.push(failure);
      waiting.push(failure);
    } else if (waiting.length && ERROR_LINE.test(line)) {
      for (const f of waiting) f.error = clean(line);
      waiting = [];
    } else if (line.includes("⎯⎯")) waiting = [];
  }
  return found;
}

/** A path as node:test prints it (relative to apps/console, or absolute on the runner) made repo-relative. */
function consoleFile(path: string): string {
  const at = path.indexOf("apps/console/");
  return at >= 0 ? path.slice(at) : `apps/console/${path.replace(/^\.\//, "")}`;
}

/** Only the console jobs run node:test. The closing "failing tests" list names the files; without it, names alone. */
function nodeFailures(lines: string[]): Failure[] {
  const start = lines.findIndex((l) => l.includes("✖ failing tests:"));
  const found: Failure[] = [];
  let file = "";
  let current: Failure | undefined;
  for (const line of lines.slice(start + 1)) {
    const at = NODE_AT.exec(line);
    const fail = NODE_FAIL.exec(line);
    if (at) file = consoleFile(clean(at[1] ?? ""));
    else if (fail) {
      current = { file, name: clean(fail[1] ?? ""), project: "console", error: "" };
      found.push(current);
      file = "";
    } else if (current && !current.error && start >= 0 && line.trim()) current.error = clean(line);
  }
  return found;
}

const logLines = (log: string): string[] =>
  log.split("\n").map((l) =>
    l
      .replace(TIMESTAMP, "")
      .replace(ANSI, "")
      .replace(/\r$/, "")
      .replace(/^apps\/console test: /, ""),
  );

export function parseFailures(log: string, job: string): Failure[] {
  const lines = logLines(log);
  const all = [...vitestFailures(lines), ...(job.includes("console-tests") ? nodeFailures(lines) : [])];
  return [...new Map(all.map((f) => [`${f.file}\n${f.name}`, f])).values()];
}

/** How long vitest says the whole file took, from its result line; undefined when the log has none (node:test prints none). */
export function fileDuration(log: string, file: string): number | undefined {
  const times = logLines(log).flatMap((line) => {
    const m = VITEST_FILE.exec(line);
    return m?.[1] === file ? [Number(m[2])] : [];
  });
  return times.length ? Math.max(...times) : undefined;
}

const EXCERPT_LINES = 80;

/** The log's lines about one failed test, from its heading to the end of its block: cleaned, at most 80. */
export function failureExcerpt(log: string, test: { file: string; name: string }): string[] {
  const lines = logLines(log);
  let start = lines.findIndex((line) => {
    const m = VITEST_FAIL.exec(line);
    if (!m || m[3] !== test.file) return false;
    return (m[4]?.startsWith(" > ") ? clean(m[4].slice(3)) : "(file)") === test.name;
  });
  let ends = (line: string): boolean => line.includes("⎯⎯");
  if (start < 0) {
    // node:test: the entry in the closing "failing tests" list.
    const list = lines.findIndex((l) => l.includes("✖ failing tests:"));
    start = lines.findIndex((line, i) => list >= 0 && i > list && clean(NODE_FAIL.exec(line)?.[1] ?? "") === test.name);
    ends = (line) => NODE_AT.test(line);
  }
  if (start < 0) return [];
  const end = lines.findIndex((line, i) => i > start && ends(line));
  return lines
    .slice(start, end < 0 ? undefined : end)
    .slice(0, EXCERPT_LINES)
    .map(clean);
}

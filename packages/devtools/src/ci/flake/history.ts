/** What `flake next` needs from the base branch's history: where a file lives now, and when changes to it landed. */
import { clean } from "./parse.js";
import type { FlakePort } from "./port.js";

export interface Commit {
  sha: string;
  date: string;
  subject: string;
}

export interface Change extends Commit {
  /** The paths the commit edited; files it only moved are left out. */
  paths: string[];
}

export interface Renames {
  /** Where the file seen at this path on this date is on the base now; undefined when it was deleted. */
  current(file: string, date: number): string | undefined;
  /** Every earlier path of the file now at `current`, itself included; a path in use again is left out. */
  paths(current: string): string[];
}

interface Rename {
  to: string;
  date: number;
}

const LOG = ["log", "--diff-merges=first-parent", "-M", "-l0", "--name-status"];

/** The renames of a log whose blocks start with `%x01%cI`, keyed by old path. */
function renamesIn(log: string): Map<string, Rename[]> {
  const found = new Map<string, Rename[]>();
  for (const block of log.split("\u0001")) {
    const [head = "", ...lines] = block.split("\n");
    const date = Date.parse(head.split("\u001f")[0] ?? "");
    for (const line of lines) {
      const [status = "", from, to] = line.split("\t");
      if (status.startsWith("R") && from && to) found.set(from, [...(found.get(from) ?? []), { to, date }]);
    }
  }
  return found;
}

/** Reads every rename in the history once, dated by when it landed on the base branch. */
export function readRenames(port: FlakePort, base: string): Renames {
  // A path renamed only inside a merged branch never landed by itself: it keeps its commit's date.
  const all = renamesIn(port.git([...LOG, "--diff-filter=R", "--format=%x01%cI", base]));
  const renames = new Map([...all, ...renamesIn(port.git([...LOG, "--diff-filter=R", "--first-parent", "--format=%x01%cI", base]))]);
  const tracked = new Set(port.git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", base]).split("\0"));
  // Only the base counts: the checkout this runs in may be behind it.
  const exists = (file: string): boolean => tracked.has(file);

  const current = (file: string, date: number, seen = new Set<string>()): string | undefined => {
    const key = `${date}\n${file}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const events = [...(renames.get(file) ?? [])].sort((a, b) => a.date - b.date);
    const later = events.find((e) => e.date > date);
    if (later) return current(later.to, later.date, seen);
    if (exists(file)) return file;
    // A branch cut before a move still names the old path after it.
    for (const e of events.reverse()) {
      const found = current(e.to, e.date, seen);
      if (found) return found;
    }
    return undefined;
  };

  let groups: Map<string, string[]> | undefined;
  return {
    current: (file, date) => current(file, date),
    paths(target) {
      if (!groups) {
        groups = new Map();
        for (const [from, events] of renames) {
          if (exists(from)) continue;
          for (const to of new Set(events.map((e) => current(e.to, e.date)))) {
            if (to && to !== from) groups.set(to, [...(groups.get(to) ?? []), from]);
          }
        }
      }
      return [target, ...(groups.get(target) ?? [])];
    },
  };
}

/** The base branch's own commits, dated by when each change landed on it: a merged branch counts from its merge. */
export function readLanded(port: FlakePort, base: string): Change[] {
  return port
    .git([...LOG, "--first-parent", "--format=%x01%h%x1f%cI%x1f%s", base])
    .split("\u0001")
    .filter(Boolean)
    .map((block) => {
      const [head = "", ...lines] = block.split("\n");
      const [sha = "", date = "", subject = ""] = head.split("\u001f");
      const paths = lines.flatMap((line) => {
        const [status = "", ...files] = line.split("\t");
        // Only an identical rename is a move alone.
        return status === "R100" ? [] : files;
      });
      return { sha, date, subject: clean(subject), paths };
    });
}

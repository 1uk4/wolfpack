/** What `flake next` needs from the base branch's history: where a file lives now, and when changes to it landed. */
import { clean } from "./parse.js";
import type { FlakePort } from "./port.js";

/** A rename this similar is a move alone, not a change to the file. */
const MOVE_SCORE = 90;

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
  /** The path a file is at now, following chains of renames; undefined when it was deleted. */
  current(file: string): string | undefined;
  /** Every path that leads to the same file as `current`, itself included. */
  paths(current: string): string[];
}

const LOG = ["log", "--diff-merges=first-parent", "-M", "-l0", "--name-status"];

/** Reads every rename in the history once. */
export function readRenames(port: FlakePort, base: string): Renames {
  const next = new Map<string, string[]>(); // old path -> new paths, newest first
  for (const line of port.git([...LOG, "--diff-filter=R", "--format=", base]).split("\n")) {
    const [status = "", from, to] = line.split("\t");
    if (!status.startsWith("R") || !from || !to) continue;
    next.set(from, [...(next.get(from) ?? []), to]);
  }

  const current = (file: string, seen = new Set<string>()): string | undefined => {
    if (port.exists(file)) return file;
    seen.add(file);
    for (const to of next.get(file) ?? []) {
      const found = seen.has(to) ? undefined : current(to, seen);
      if (found) return found;
    }
    return undefined;
  };

  let groups: Map<string, string[]> | undefined;
  return {
    current: (file) => current(file),
    paths(target) {
      if (!groups) {
        groups = new Map();
        for (const from of next.keys()) {
          const to = current(from);
          if (to && to !== from) groups.set(to, [...(groups.get(to) ?? []), from]);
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
        return status.startsWith("R") && Number(status.slice(1)) >= MOVE_SCORE ? [] : files;
      });
      return { sha, date, subject: clean(subject), paths };
    });
}

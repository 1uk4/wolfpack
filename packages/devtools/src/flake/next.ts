/** `flake next`: rank the confirmed flaky tests and describe the one to fix now. */
import { type Attempt, readFlakeLog, type Sighting } from "./log.js";
import { clean } from "./parse.js";
import type { FlakePort } from "./port.js";

interface Commit {
  sha: string;
  date: string;
  subject: string;
}

export interface Dossier {
  id: string;
  file: string;
  name: string;
  project: string;
  possiblyFixed: boolean;
  sightings: Pick<Sighting, "date" | "url" | "error">[];
  commits: Commit[];
  attempts: Pick<Attempt, "date" | "outcome">[];
}

/** The file comes from a CI log: only a plain path inside the repo is ever looked up. */
const inRepo = (file: string): boolean => file !== "" && !file.startsWith("/") && !file.startsWith("-") && !file.split("/").includes("..");

function commitsSince(port: FlakePort, base: string, file: string, since: string): Commit[] {
  return port
    .git(["log", "--format=%h%x1f%cI%x1f%s", `--since=${since}`, base, "--", file])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", date = "", subject = ""] = line.split("\u001f");
      return { sha, date, subject: clean(subject) };
    });
}

/** Ids named by a `flake-id: <id>` line in any open PR. */
function idsWithOpenPr(port: FlakePort): Set<string> {
  const prs = JSON.parse(port.gh(["pr", "list", "--state", "open", "--limit", "200", "--json", "body"])) as { body: string }[];
  return new Set(prs.flatMap((pr) => [...pr.body.matchAll(/flake-id:\s*([\w-]+)/g)].map((m) => m[1] ?? "")));
}

export function nextFlake(port: FlakePort, opts: { log: string; base: string }): Dossier | undefined {
  const { sightings, attempts } = readFlakeLog(port, opts.log);
  const byTest = new Map<string, Sighting[]>();
  for (const s of sightings.values()) {
    if (s.status !== "confirmed") continue;
    byTest.set(s.testId, [...(byTest.get(s.testId) ?? []), s]);
  }
  if (!byTest.size) return undefined;

  const withPr = idsWithOpenPr(port);
  const candidates = [...byTest].flatMap(([id, list]) => {
    list.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const first = list[0]!;
    const last = list.at(-1)!;
    const past = attempts.filter((a) => a.testId === id);
    const parked = past.some((a) => a.outcome === "parked") || past.filter((a) => a.outcome === "failed").length >= 2;
    if (parked || withPr.has(id) || !inRepo(last.file) || !port.exists(last.file)) return [];
    const commits = commitsSince(port, opts.base, last.file, first.date);
    const possiblyFixed = commits.some((c) => Date.parse(c.date) > Date.parse(last.date));
    return [{ id, last, list, past, commits, possiblyFixed }];
  });
  candidates.sort(
    (a, b) => Number(a.possiblyFixed) - Number(b.possiblyFixed) || b.list.length - a.list.length || Date.parse(b.last.date) - Date.parse(a.last.date),
  );

  const top = candidates[0];
  if (!top) return undefined;
  return {
    id: clean(top.id),
    file: clean(top.last.file),
    name: clean(top.last.name),
    project: clean(top.last.project),
    possiblyFixed: top.possiblyFixed,
    sightings: top.list.map((s) => ({ date: clean(s.date), url: clean(s.url), error: clean(s.error) })),
    commits: top.commits,
    attempts: top.past.map((a) => ({ date: clean(a.date), outcome: a.outcome })),
  };
}

export function formatDossier(d: Dossier): string {
  return [
    `flake-id: ${d.id}${d.possiblyFixed ? "  (possibly-fixed: the file changed after the last sighting)" : ""}`,
    `file: ${d.file}`,
    `name: ${d.name}`,
    `project: ${d.project}`,
    `sightings (${d.sightings.length}):`,
    ...d.sightings.map((s) => `  ${s.date}  ${s.error}  ${s.url}`),
    `commits to the file since the first sighting (${d.commits.length}):`,
    ...d.commits.map((c) => `  ${c.sha}  ${c.date}  ${c.subject}`),
    `past attempts (${d.attempts.length}):`,
    ...d.attempts.map((a) => `  ${a.date}  ${a.outcome}`),
  ].join("\n");
}

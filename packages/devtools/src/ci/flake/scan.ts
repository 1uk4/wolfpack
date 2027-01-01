/** `flake scan`: re-run CI runs in, sightings of the tests their earlier attempts failed out. */
import { readJobLog } from "./job-log.js";
import { appendRecords, readFlakeLog, type Scanned, type Sighting, sightingKey } from "./log.js";
import { clean, parseFailures, testId } from "./parse.js";
import type { FlakePort } from "./port.js";

const WORKFLOWS = ["ci.yml", "after-merge.yml"];

/** One run as the REST API lists it, which names the head repository. */
interface Run {
  id: number;
  run_attempt: number;
  status: string;
  head_sha: string;
  head_branch: string;
  created_at: string;
  html_url: string;
  head_repository: { full_name: string } | null;
}

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  started_at: string;
}

/** A 404 can also mean the token lacks access, so it is final only once the run is this old. */
const NOT_FOUND_IS_GONE_MS = 7 * 86_400_000;

/** A log GitHub no longer has: asking again will not bring it back. */
const isGone = (why: string, runAgeMs: number): boolean => why.includes("HTTP 410") || (why.includes("HTTP 404") && runAgeMs > NOT_FOUND_IS_GONE_MS);

const message = (err: unknown): string => clean(err instanceof Error ? err.message : String(err));

/** GitHub returns at most 1000 runs for a filtered list. */
function listRuns(port: FlakePort, repo: string, workflow: string, from: string): Run[] {
  const runs: Run[] = [];
  let total = 0;
  for (let page = 1; page <= 10; page++) {
    const path = `repos/${repo}/actions/workflows/${workflow}/runs?created=${encodeURIComponent(`>=${from}`)}&per_page=100&page=${page}`;
    const body = JSON.parse(port.gh(["api", path])) as { total_count: number; workflow_runs: Run[] };
    total = body.total_count;
    runs.push(...body.workflow_runs);
    if (!body.workflow_runs.length || runs.length >= total) break;
  }
  if (total > runs.length) port.warn(`${workflow}: ${total} runs since ${from}, only ${runs.length} listed; use a smaller --since`);
  return runs;
}

export function listJobs(port: FlakePort, repo: string, runId: number, attempt: number): Job[] {
  const jobs: Job[] = [];
  for (let page = 1; ; page++) {
    const out = port.gh(["api", `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`]);
    const batch = (JSON.parse(out) as { jobs: Job[] }).jobs;
    jobs.push(...batch);
    if (batch.length < 100) return jobs;
  }
}

/** `unread` says, per job log or job list that could not be read and may still exist, why. */
export function scanRuns(port: FlakePort, opts: { since: number; log: string }): { runs: number; added: Sighting[]; unread: string[] } {
  port.gh(["auth", "status"]); // fails here, with one clear message, when gh is missing or logged out
  const repo = (JSON.parse(port.gh(["repo", "view", "--json", "nameWithOwner"])) as { nameWithOwner: string }).nameWithOwner;
  const from = new Date(port.now().getTime() - opts.since * 86_400_000).toISOString().slice(0, 10);
  // A fork's code writes its own logs, so its runs are not evidence.
  const runs = WORKFLOWS.flatMap((workflow) => listRuns(port, repo, workflow, from)).filter((r) => r.run_attempt > 1 && r.head_repository?.full_name === repo);

  const { sightings: known, scanned } = readFlakeLog(port, opts.log);
  const added: Sighting[] = [];
  const unread: string[] = [];
  const couldNotRead = (why: string): void => {
    unread.push(why);
    port.warn(why);
  };
  for (const run of runs) {
    if (scanned.get(run.id) === run.run_attempt) continue;
    const found: Sighting[] = [];
    let complete = run.status === "completed";
    const attempts = new Map<number, Job[]>();
    for (let n = 1; n <= run.run_attempt; n++) {
      try {
        attempts.set(n, listJobs(port, repo, run.id, n));
      } catch (err) {
        complete = false;
        couldNotRead(`run ${run.id} attempt ${n}: ${message(err)}`);
      }
    }
    const seen = new Set<string>(); // a job carried over into a later attempt keeps its start time
    for (let n = 1; n < run.run_attempt; n++) {
      for (const job of attempts.get(n) ?? []) {
        const failed = job.conclusion === "failure" || job.conclusion === "timed_out";
        const execution = `${job.name}\n${job.started_at}`;
        if (!failed || job.name === "ci" || seen.has(execution)) continue;
        seen.add(execution);
        let log: string;
        try {
          log = readJobLog(port, repo, job.id);
        } catch (err) {
          const why = message(err);
          const warning = `job ${job.id} (${clean(job.name)}): no log: ${why}`;
          if (isGone(why, port.now().getTime() - Date.parse(run.created_at))) port.warn(warning);
          else {
            complete = false;
            couldNotRead(warning);
          }
          continue;
        }
        const passedLater = [...attempts].some(([m, jobs]) => m > n && jobs.some((j) => j.name === job.name && j.conclusion === "success"));
        const failures = parseFailures(log, job.name);
        if (!failures.length) port.warn(`${clean(job.name)}: failed, but no test failure was found: ${run.html_url}/attempts/${n}`);
        for (const failure of failures) {
          const sighting: Sighting = {
            type: "sighting",
            testId: testId(failure.file, failure.name),
            ...failure,
            runId: run.id,
            attempt: n,
            job: clean(job.name),
            sha: clean(run.head_sha),
            branch: clean(run.head_branch),
            date: run.created_at,
            url: `${run.html_url}/attempts/${n}`,
            status: passedLater ? "confirmed" : "unconfirmed",
          };
          const before = known.get(sightingKey(sighting));
          if (before && (before.status === "confirmed" || sighting.status === "unconfirmed")) continue;
          known.set(sightingKey(sighting), sighting);
          found.push(sighting);
        }
      }
    }
    const done: Scanned[] = complete ? [{ type: "scanned", runId: run.id, attempts: run.run_attempt, date: port.now().toISOString() }] : [];
    appendRecords(port, opts.log, [...found, ...done]);
    added.push(...found);
  }
  return { runs: runs.length, added, unread };
}

/** `flake scan`: re-run CI runs in, sightings of the tests their earlier attempts failed out. */
import { createHash } from "node:crypto";
import { appendSightings, readFlakeLog, type Sighting, sightingKey } from "./log.js";
import { clean, parseFailures } from "./parse.js";
import type { FlakePort } from "./port.js";

const WORKFLOWS = ["ci.yml", "after-merge.yml"];

interface Run {
  databaseId: number;
  attempt: number;
  headSha: string;
  headBranch: string;
  createdAt: string;
  url: string;
}

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  started_at: string;
}

const message = (err: unknown): string => clean(err instanceof Error ? err.message : String(err));

export function scanRuns(port: FlakePort, opts: { since: number; log: string }): { runs: number; added: Sighting[] } {
  port.gh(["auth", "status"]); // fails here, with one clear message, when gh is missing or logged out
  const repo = (JSON.parse(port.gh(["repo", "view", "--json", "nameWithOwner"])) as { nameWithOwner: string }).nameWithOwner;
  const from = new Date(port.now().getTime() - opts.since * 86_400_000).toISOString().slice(0, 10);
  const runs = WORKFLOWS.flatMap(
    (workflow) =>
      JSON.parse(
        port.gh([
          "run",
          "list",
          "--workflow",
          workflow,
          "--created",
          `>=${from}`,
          "--limit",
          "1000",
          "--json",
          "databaseId,attempt,headSha,headBranch,createdAt,url",
        ]),
      ) as Run[],
  ).filter((r) => r.attempt > 1);

  const known = readFlakeLog(port, opts.log).sightings;
  const added: Sighting[] = [];
  for (const run of runs) {
    const attempts = new Map<number, Job[]>();
    for (let n = 1; n <= run.attempt; n++) {
      try {
        const out = port.gh(["api", `repos/${repo}/actions/runs/${run.databaseId}/attempts/${n}/jobs?per_page=100`]);
        attempts.set(n, (JSON.parse(out) as { jobs: Job[] }).jobs);
      } catch (err) {
        port.warn(`run ${run.databaseId} attempt ${n}: ${message(err)}`);
      }
    }
    const seen = new Set<string>(); // a job carried over into a later attempt keeps its start time
    for (let n = 1; n < run.attempt; n++) {
      for (const job of attempts.get(n) ?? []) {
        const failed = job.conclusion === "failure" || job.conclusion === "timed_out";
        const execution = `${job.name}\n${job.started_at}`;
        if (!failed || job.name === "ci" || seen.has(execution)) continue;
        seen.add(execution);
        let log: string;
        try {
          log = port.gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]);
        } catch (err) {
          port.warn(`job ${job.id} (${clean(job.name)}): no log: ${message(err)}`);
          continue;
        }
        const passedLater = [...attempts].some(([m, jobs]) => m > n && jobs.some((j) => j.name === job.name && j.conclusion === "success"));
        for (const failure of parseFailures(log, job.name)) {
          const sighting: Sighting = {
            type: "sighting",
            testId: createHash("sha256").update(`${failure.file}\n${failure.name}`).digest("hex").slice(0, 12),
            ...failure,
            runId: run.databaseId,
            attempt: n,
            job: clean(job.name),
            sha: clean(run.headSha),
            branch: clean(run.headBranch),
            date: run.createdAt,
            url: `${run.url}/attempts/${n}`,
            status: passedLater ? "confirmed" : "unconfirmed",
          };
          const before = known.get(sightingKey(sighting));
          if (before && (before.status === "confirmed" || sighting.status === "unconfirmed")) continue;
          known.set(sightingKey(sighting), sighting);
          added.push(sighting);
        }
      }
    }
  }
  appendSightings(port, opts.log, added);
  return { runs: runs.length, added };
}

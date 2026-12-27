"use client";
// Owner confirm screens for workspace cleanup and rebuild. Nothing is sent until the owner confirms what the plan lists.
import { isMissingRoute } from "../../../shared/workspaces/live-hub";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../shared/ui/button";
import { Sheet } from "../../../shared/ui/sheet";
import type { Backend, CleanupPlan, CleanupResults, RebuildJob, RebuildPlan } from "../hooks";

const NOT_YET = "Not available until this wolf is updated.";
const planErr = (e: unknown): string => (isMissingRoute(e) ? NOT_YET : errOf(e).message);
const errOf = (e: unknown): { code?: string; message: string; details?: Record<string, unknown> } => {
  const x = e as { code?: string; message?: string; details?: Record<string, unknown> } | null;
  return { code: x?.code, message: x?.message ?? "Something went wrong.", details: x?.details };
};
export const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const Mono = ({ children }: { children: ReactNode }): ReactNode => (
  <code className="block max-w-full whitespace-pre-wrap break-all rounded border bg-muted px-2 py-1 font-mono text-xs">{children}</code>
);
const Btn = (p: React.ComponentProps<typeof Button>): ReactNode => <Button {...p} className={`min-h-11 md:min-h-9 ${p.className ?? ""}`} />;

// ── Cleanup ──────────────────────────────────────────────────────────────

export interface CleanupProps {
  backend: Backend;
  wolf: string;
  root: string;
  repo?: string;
  paths?: string[];
  focus?: string;
  onClose: () => void;
  onApplied: () => void;
  now?: () => number;
}

/** Items the daemon would act on; "report-only" ones are shown greyed and can never be applied. */
export const applyable = (plan: CleanupPlan): CleanupPlan["items"] => plan.items.filter((i) => i.action !== "report-only");

export function CleanupDialog({ backend, wolf, root, repo, paths, focus, onClose, onApplied, now = Date.now }: CleanupProps): ReactNode {
  const [plan, setPlan] = useState<CleanupPlan | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<CleanupResults["results"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(() => now());
  const load = useCallback(() => {
    setPlan(null);
    setError(null);
    (repo ? backend.cleanupPlan(wolf, root, paths, repo) : backend.cleanupPlan(wolf, root, paths)).then(
      (p) => {
        setPlan(p);
        // Nothing is picked by default when any item is risky (refused); otherwise every removable item is.
        // Opened from one row: tick only that branch, if it is removable. Otherwise nothing is ticked when any item is risky.
        setPicked(
          new Set(
            focus
              ? applyable(p)
                  .filter((i) => i.branch === focus)
                  .map((i) => i.path)
              : p.items.some((i) => i.action === "report-only")
                ? []
                : applyable(p).map((i) => i.path),
          ),
        );
        setTick(now());
      },
      (e: unknown) => setError(planErr(e)),
    );
  }, [backend, wolf, root, repo, paths, focus, now]);
  useEffect(load, [load]);
  useEffect(() => {
    const t = setInterval(() => setTick(now()), 1000);
    return () => clearInterval(t);
  }, [now]);
  const left = plan ? plan.expiresAt - tick : 0;
  const expired = !!plan && left <= 0;
  const chosen = plan
    ? applyable(plan)
        .filter((i) => picked.has(i.path))
        .map((i) => i.path)
    : [];
  const apply = async () => {
    if (!plan || expired || chosen.length === 0) return;
    setBusy(true);
    try {
      setResults((await (repo ? backend.cleanupApply(wolf, root, plan.token, chosen, repo) : backend.cleanupApply(wolf, root, plan.token, chosen))).results);
      onApplied();
    } catch (e) {
      setError(errOf(e).message);
    } finally {
      setBusy(false);
    }
  };
  const footer = results ? (
    <Btn onClick={onClose}>Done</Btn>
  ) : (
    <>
      <Btn variant="outline" onClick={onClose}>
        Cancel
      </Btn>
      {expired ? (
        <Btn onClick={load}>Re-check</Btn>
      ) : (
        <Btn variant="destructive" disabled={busy || chosen.length === 0} onClick={() => void apply()}>
          {chosen.length ? `Remove ${chosen.length}` : "Remove"}
        </Btn>
      )}
    </>
  );
  return (
    <Sheet open onClose={onClose} title="Clean up worktrees" footer={footer}>
      <div className="space-y-3 text-sm">
        {error ? (
          <p role="alert" className="text-destructive">
            {error}{" "}
            <button type="button" className="min-h-11 underline" onClick={load}>
              Re-check
            </button>
          </p>
        ) : null}
        {!plan && !error ? <p className="text-muted-foreground">Checking what is safe to remove…</p> : null}
        {plan && !results ? (
          <>
            <p className="text-muted-foreground">These worktrees and branches would be removed. Greyed items are not safe and will not be touched.</p>
            {plan.items.some((i) => i.action === "report-only") && picked.size === 0 ? (
              <p className="text-xs text-muted-foreground">Some items are not safe, so nothing is ticked. Tick what you want removed.</p>
            ) : null}
            <ul className="space-y-2" aria-label="Cleanup items">
              {plan.items.map((i) => {
                const refused = i.action === "report-only";
                return (
                  <li key={i.path} className={`rounded-lg border p-2 ${refused ? "opacity-60" : ""}`} data-refused={refused ? "true" : undefined}>
                    <label className="flex min-h-11 items-start gap-2" aria-label={i.branch ?? i.path}>
                      <input
                        type="checkbox"
                        className="mt-1 size-5"
                        disabled={refused || expired}
                        checked={!refused && picked.has(i.path)}
                        onChange={(e) =>
                          setPicked((p) => {
                            const n = new Set(p);
                            if (e.target.checked) n.add(i.path);
                            else n.delete(i.path);
                            return n;
                          })
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-all font-mono text-xs">{i.branch ?? i.path}</span>
                        <span className="block break-all text-xs text-muted-foreground">{i.path}</span>
                        <span className="block text-xs">
                          {refused ? "Not removed: " : i.action === "remove-worktree" ? "Folder only, branch stays. " : "Folder and branch. "}
                          {i.reasons.join("; ")}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <p role="status" className="text-xs text-muted-foreground">
              {expired ? "This check has expired. Re-check before removing anything." : `This check is valid for ${Math.ceil(left / 1000)} s.`}
            </p>
          </>
        ) : null}
        {results ? (
          <ul className="space-y-2" aria-label="Cleanup results">
            {results.map((r) => (
              <li key={r.path} className="rounded-lg border p-2 text-xs">
                <span className="block break-all font-mono">{r.branch ?? r.path}</span>
                {r.outcome === "removed"
                  ? "Removed."
                  : r.outcome === "partial"
                    ? `Partly removed${r.reason ? `: ${r.reason}` : "."}`
                    : `Not removed${r.reason ? `: ${r.reason}` : "."}`}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Sheet>
  );
}

// ── Rebuild ──────────────────────────────────────────────────────────────

export interface RebuildProps {
  backend: Backend;
  wolf: string;
  root: string;
  repo?: string;
  onClose: () => void;
  now?: () => number;
  pollMs?: number;
}
const PHASE: Record<string, string> = {
  queued: "Waiting in the queue",
  clone: "Cloning",
  checkout: "Checking out",
  "step-start": "Running a setup step",
  "step-end": "Finished a step",
  warning: "Warning",
  done: "Done",
  failed: "Failed",
  aborted: "Stopped",
};
const dirtyWarning = (w: string): boolean => /dirty|uncommitted/i.test(w);

export function RebuildDialog({ backend, wolf, root, repo, onClose, now = Date.now, pollMs = 2000 }: RebuildProps): ReactNode {
  const [plan, setPlan] = useState<RebuildPlan | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyJob, setBusyJob] = useState<string | null>(null);
  const [forceAsk, setForceAsk] = useState(false);
  const [sending, setSending] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const load = useCallback(() => {
    setPlan(null);
    setError(null);
    (repo ? backend.rebuildPlan(wolf, root, repo) : backend.rebuildPlan(wolf, root)).then(setPlan, (e: unknown) => setError(planErr(e)));
  }, [backend, wolf, root, repo]);
  useEffect(load, [load]);
  const dirty = !!plan?.warnings.some(dirtyWarning);
  const start = async (force: boolean) => {
    if (!plan) return;
    if (dirty && !force) return setForceAsk(true);
    setSending(true);
    setError(null);
    try {
      setJobId(
        (
          await (repo
            ? backend.rebuild(wolf, root, plan.digest, force ? true : undefined, repo)
            : backend.rebuild(wolf, root, plan.digest, force ? true : undefined))
        ).jobId,
      );
    } catch (e) {
      const x = errOf(e);
      if (x.code === "preview_stale" && x.details?.reason === "digest_mismatch") {
        setNote("The workspace manifest changed since you reviewed it. Review again.");
        load();
      } else if (x.code === "busy") setBusyJob(typeof x.details?.jobId === "string" ? x.details.jobId : "");
      else if (x.code === "preview_stale" && x.details?.reason === "dirty") setForceAsk(true);
      else setError(x.message);
    } finally {
      setSending(false);
    }
  };
  if (jobId) return <RebuildProgress backend={backend} wolf={wolf} jobId={jobId} onClose={onClose} now={now} pollMs={pollMs} />;
  const footer = (
    <>
      <Btn variant="outline" onClick={onClose}>
        Cancel
      </Btn>
      {forceAsk ? (
        <Btn variant="destructive" disabled={sending} onClick={() => void start(true)}>
          Rebuild anyway
        </Btn>
      ) : (
        <Btn disabled={!plan || sending || !!busyJob} onClick={() => void start(false)}>
          {dirty ? "Continue…" : "Rebuild"}
        </Btn>
      )}
    </>
  );
  return (
    <Sheet open onClose={onClose} title="Rebuild workspace" footer={footer}>
      <div className="space-y-3 text-sm">
        {note ? (
          <p role="alert" className="text-amber-700 dark:text-amber-300">
            {note}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        {busyJob !== null ? (
          <p role="alert">
            A rebuild is already running.
            {busyJob ? (
              <>
                {" "}
                <button type="button" className="min-h-11 underline" onClick={() => setJobId(busyJob)}>
                  Show it
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {!plan && !error ? <p className="text-muted-foreground">Reading the workspace manifest…</p> : null}
        {plan ? (
          <dl className="space-y-3">
            <div>
              <dt className="text-xs text-muted-foreground">Origin</dt>
              <dd>
                <Mono>{plan.manifest.origin}</Mono>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Base</dt>
              <dd>
                <Mono>{plan.manifest.base}</Mono>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Target folder</dt>
              <dd>
                <Mono>{plan.targetDir}</Mono>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Setup steps (run in this order)</dt>
              <dd>
                <ol className="space-y-2">
                  {plan.manifest.setup.map((s, i) => (
                    <li key={i}>
                      <span className="text-xs">
                        {s.name ?? `Step ${i + 1}`} · stops after {s.timeoutSec ?? "?"} s
                      </span>
                      <Mono>{s.run.join(" ")}</Mono>
                    </li>
                  ))}
                </ol>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Keys it needs (names only)</dt>
              <dd className="font-mono text-xs">{plan.manifest.env.length ? plan.manifest.env.join(", ") : "none"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Manifest fingerprint</dt>
              <dd className="font-mono text-xs" title={plan.digest}>
                {plan.digest.slice(0, 10)}
              </dd>
            </div>
            {plan.warnings.length ? (
              <div>
                <dt className="text-xs text-muted-foreground">Warnings</dt>
                <dd>
                  <ul className="list-disc pl-4 text-xs">
                    {plan.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
            {forceAsk ? (
              <p role="alert" className="text-destructive">
                The target folder has uncommitted changes. Rebuilding anyway can overwrite them.
              </p>
            ) : null}
          </dl>
        ) : null}
      </div>
    </Sheet>
  );
}

export function RebuildProgress({
  backend,
  wolf,
  jobId,
  onClose,
  now = Date.now,
  pollMs = 2000,
}: {
  backend: Backend;
  wolf: string;
  jobId: string;
  onClose: () => void;
  now?: () => number;
  pollMs?: number;
}): ReactNode {
  const [job, setJob] = useState<RebuildJob | null>(null);
  const [phase, setPhase] = useState<{ phase: string; step?: string } | null>(null);
  const [t0] = useState(() => now());
  const [tick, setTick] = useState(t0);
  const finished = useRef(false);
  const fetchJob = useCallback(async () => {
    try {
      const j = await backend.rebuildJob(wolf, jobId);
      setJob(j);
      if (j.state !== "running") finished.current = true;
    } catch {
      /* the next poll or frame retries */
    }
  }, [backend, wolf, jobId]);
  useEffect(() => {
    void fetchJob();
    const t = setInterval(() => {
      if (!finished.current) void fetchJob();
    }, pollMs);
    return () => clearInterval(t);
  }, [fetchJob, pollMs]);
  useEffect(() => {
    const t = setInterval(() => setTick(now()), 500);
    return () => clearInterval(t);
  }, [now]);
  useEffect(() => {
    const ac = new AbortController();
    void (async () => {
      try {
        for await (const e of backend.events(wolf, ac.signal)) {
          if (e.type !== "workspace.rebuild" || e.jobId !== jobId) continue;
          setPhase({ phase: e.phase, ...(e.step ? { step: e.step } : {}) });
          if (e.phase === "done" || e.phase === "failed" || e.phase === "aborted") await fetchJob();
        }
      } catch {
        /* no stream: polling carries on */
      }
    })();
    return () => ac.abort();
  }, [backend, wolf, jobId, fetchJob]);
  const running = !job || job.state === "running";
  const r = job?.result;
  const started = job?.startedAt ?? t0;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Rebuild workspace"
      footer={
        running ? (
          <Btn variant="destructive" onClick={() => void backend.rebuildAbort(wolf, jobId).then(fetchJob, () => undefined)}>
            Stop
          </Btn>
        ) : (
          <Btn onClick={onClose}>Done</Btn>
        )
      }
    >
      <div className="space-y-3 text-sm">
        {running ? (
          <div role="status" className="space-y-1">
            <p>
              {PHASE[phase?.phase ?? "queued"] ?? phase?.phase}
              {phase?.step ? `: ${phase.step}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">Elapsed {secs(Math.max(0, tick - started))}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-lg font-medium">
              {job!.state === "done" && r?.ok !== false ? "Ready to use" : job!.state === "aborted" ? "Stopped" : "Rebuild failed"}
            </p>
            {r?.timeToUsableMs !== undefined ? (
              <p data-testid="time-to-usable" className="text-2xl font-semibold">
                {secs(r.timeToUsableMs)} <span className="text-sm font-normal text-muted-foreground">until usable</span>
              </p>
            ) : null}
            {r?.error ? (
              <p role="alert" className="break-words text-destructive">
                {r.error}
              </p>
            ) : null}
            {r?.stale ? <p className="text-xs">The latest fetch was stale: the checkout may be behind the origin.</p> : null}
            {r?.missingEnv.length ? (
              <p className="text-xs">
                Missing keys: <span className="font-mono">{r.missingEnv.join(", ")}</span>. Add them in Pack keys.
              </p>
            ) : null}
            {r?.warnings.length ? (
              <ul className="list-disc pl-4 text-xs">
                {r.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            ) : null}
            {r ? (
              <ul aria-label="Step times" className="space-y-1 text-xs">
                {r.steps.map((s, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2">
                    <span className="font-mono">{s.name}</span>
                    <span>
                      {secs(s.ms)}
                      {s.queueMs ? ` · waited ${secs(s.queueMs)} in queue` : ""}
                      {s.code ? ` · exit ${s.code}` : ""}
                      {s.timedOut ? " · timed out" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </div>
    </Sheet>
  );
}

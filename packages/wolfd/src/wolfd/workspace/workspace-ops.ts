import { appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WorkspaceEvent } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { workspace } from "../adapters/workspace.js";
import { registeredRoot, type WorkspaceApiDeps } from "./workspace-api.js";
import { type InstallLimiter, type RebuildEvent, type RebuildResult } from "@wolfpack/workspaces";
const { defaultInstallLimiter, loadManifest, locatePnpm, manifestDigest, manifestRef, rebuildWorkspace, validateOrigin: defaultValidateOrigin } = workspace();

/** Cleanup plan tokens live this long (the core's default). */
const CLEANUP_TTL_MS = 60_000;
const JOBS_KEPT = 20;

export interface WorkspaceOpsDeps {
  /** Registered-root check and the branch index (invalidated after a cleanup). */
  api: () => WorkspaceApiDeps;
  /** The wolf's den: `cleanup.log` and `rebuild.log` live here. Unset: no log. */
  den?: string;
  /** Every rebuild target stays strictly under this directory. */
  workspacesRoot: string;
  /** pnpm store; must be on the same filesystem as workspacesRoot. Default `<workspacesRoot>/.pnpm-store`. */
  storeDir?: string;
  /** Explicit pnpm; otherwise `locatePnpm()` finds one. */
  pnpmPath?: string;
  /** Resolves a declared env name to its value (the wolf's effective env, which carries the Pack keys). Never process.env. */
  keyStore: (name: string) => string | undefined;
  emit: (ev: WorkspaceEvent) => void;
  /** Test seam at construction: permit a local bare origin. Never reachable from a request. */
  validateOrigin?: (origin: string) => boolean;
  /** Test seam at construction (a local bare origin needs `file`). Never reachable from a request. */
  gitAllowProtocol?: string;
  limiter?: InstallLimiter;
  now?: () => number;
}

type JobState = "running" | "done" | "failed" | "aborted";
interface Job {
  jobId: string;
  state: JobState;
  targetDir: string;
  digest: string;
  manifestRef: string;
  startedAt: number;
  result?: RebuildResult;
  ac: AbortController;
  done: Promise<void>;
}

export function createWorkspaceOps(deps: WorkspaceOpsDeps) {
  const now = deps.now ?? Date.now;
  const jobs = new Map<string, Job>();
  const running = new Map<string, string>(); // targetDir -> jobId
  const storeDir = deps.storeDir ?? join(deps.workspacesRoot, ".pnpm-store");
  const check = (v: unknown): never => {
    throw new HttpError("invalid_request", String(v));
  };
  const logLine = async (file: string, line: string) => {
    if (!deps.den) return;
    try {
      await appendFile(join(deps.den, file), `${new Date(now()).toISOString()} ${line.replace(/[\x00-\x1f\x7f]/g, " ")}\n`);
    } catch {
      /* the log is best effort */
    }
  };
  const at = () => new Date(now()).toISOString();

  async function loadAt(root: string) {
    const real = await registeredRoot(deps.api(), root);
    try {
      const ref = await manifestRef(real);
      return { real, ref, manifest: await loadManifest(real, ref.slice(ref.indexOf("@") + 1)) };
    } catch (e) {
      return check(`cannot load the workspace manifest: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 300)}`);
    }
  }

  return {
    async cleanupPlan(body: { root: string; paths?: string[] }) {
      const api = deps.api();
      const real = await registeredRoot(api, body.root);
      if (!api.branches) throw new HttpError("not_found", "workspace API is not available on this wolf");
      const plan = await workspace().planCleanup(api.branches, real, { ttlMs: CLEANUP_TTL_MS, ...(deps.now ? { now: deps.now } : {}) });
      const sel = body.paths ? new Set(body.paths) : undefined;
      return { token: plan.token, expiresAt: now() + CLEANUP_TTL_MS, items: sel ? plan.items.filter((i) => sel.has(i.path)) : plan.items };
    },

    async cleanupApply(body: { root: string; token: string; paths: string[] }) {
      const api = deps.api();
      const real = await registeredRoot(api, body.root);
      if (!api.branches) throw new HttpError("not_found", "workspace API is not available on this wolf");
      const results = await workspace().applyCleanup(api.branches, real, body.token, body.paths, {
        ttlMs: CLEANUP_TTL_MS,
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.den ? { logFile: join(deps.den, "cleanup.log") } : {}),
      });
      api.branches.invalidate();
      return { results };
    },

    /** The confirm-screen data. Reads the committed manifest; runs nothing from it. */
    async rebuildPlan(body: { root: string }) {
      const { manifest, ref } = await loadAt(body.root);
      const targetDir = join(deps.workspacesRoot, `${manifest.name}-rebuild`);
      const warnings: string[] = [];
      if (!(deps.validateOrigin ?? defaultValidateOrigin)(manifest.origin))
        warnings.push("origin is not allowed (https://, ssh://, git:// or git@host:path only); the rebuild will refuse");
      if (existsSync(join(targetDir, ".git"))) warnings.push("an existing clone at the target will be reused");
      for (const n of manifest.env) if (deps.keyStore(n) === undefined) warnings.push(`env ${n} has no key on this machine`);
      return {
        manifest: {
          name: manifest.name,
          origin: manifest.origin,
          base: manifest.base,
          setup: manifest.setup.map((s) => ({ ...(s.name ? { name: s.name } : {}), run: s.run, timeoutSec: s.timeoutSec })),
          env: manifest.env,
        },
        digest: manifestDigest(manifest),
        manifestRef: ref,
        targetDir,
        warnings,
      };
    },

    /** The trust gate: reloads the manifest and runs it only when its digest is the one the owner confirmed. */
    async rebuildStart(body: { root: string; digest: string; force?: boolean }) {
      const { manifest, ref } = await loadAt(body.root);
      const digest = manifestDigest(manifest);
      if (digest !== body.digest)
        throw new HttpError("preview_stale", "the workspace manifest changed since the plan; plan again and confirm", undefined, { reason: "digest_mismatch" });
      const targetDir = join(deps.workspacesRoot, `${manifest.name}-rebuild`);
      if (running.has(targetDir)) throw new HttpError("busy", "a rebuild of this target is already running", undefined, { jobId: running.get(targetDir)! });
      const jobId = randomUUID().slice(0, 8);
      running.set(targetDir, jobId); // reserved before any await; released in the job's finally
      const ac = new AbortController();
      const job: Job = { jobId, state: "running", targetDir, digest, manifestRef: ref, startedAt: now(), ac, done: Promise.resolve() };
      jobs.set(jobId, job);
      for (const [id, j] of jobs) if (jobs.size > JOBS_KEPT && j.state !== "running") jobs.delete(id);
      const emit = (phase: Extract<WorkspaceEvent, { type: "workspace.rebuild" }>["phase"], step?: string) =>
        deps.emit({ type: "workspace.rebuild", jobId, phase, ...(step ? { step } : {}), at: at() });
      emit("queued");
      const onEvent = (e: RebuildEvent) => {
        if (e.type === "clone") emit("clone");
        else if (e.type === "checkout") emit("checkout");
        else if (e.type === "step-start") emit("step-start", redact(e.name));
        else if (e.type === "step-end") emit("step-end", redact(e.name));
        else emit("warning");
      };
      const secrets = manifest.env.map((n) => deps.keyStore(n)).filter((v): v is string => typeof v === "string" && v.length >= 4);
      const redact = (s: string) => secrets.reduce((acc, v) => acc.split(v).join("***"), s);
      job.done = (async () => {
        try {
          let result: RebuildResult;
          try {
            result = await rebuildWorkspace({
              manifest,
              targetDir,
              workspacesRoot: deps.workspacesRoot,
              storeDir,
              keyStore: (n) => (manifest.env.includes(n) ? deps.keyStore(n) : undefined),
              onEvent,
              signal: ac.signal,
              limiter: deps.limiter ?? defaultInstallLimiter,
              ...(deps.pnpmPath ? { pnpmPath: deps.pnpmPath } : { findPnpm: () => locatePnpm() }),
              ...(deps.validateOrigin ? { validateOrigin: deps.validateOrigin } : {}),
              ...(deps.gitAllowProtocol ? { gitAllowProtocol: deps.gitAllowProtocol } : {}),
              ...(body.force ? { force: true } : {}),
            });
          } catch (e) {
            result = {
              ok: false,
              steps: [],
              cloneMs: 0,
              checkoutMs: 0,
              totalMs: now() - job.startedAt,
              missingEnv: [],
              warnings: [],
              error: e instanceof Error ? e.message : String(e),
            };
          }
          result = { ...result, warnings: result.warnings.map(redact), ...(result.error !== undefined ? { error: redact(result.error) } : {}) };
          job.result = result;
          job.state = result.ok ? "done" : ac.signal.aborted ? "aborted" : "failed";
          emit(job.state === "done" ? "done" : job.state === "aborted" ? "aborted" : "failed");
          await logLine("rebuild.log", `job=${jobId} digest=${digest} ref=${ref} ok=${result.ok} timeToUsableMs=${result.timeToUsableMs ?? "-"}`);
        } finally {
          running.delete(targetDir);
        }
      })().catch((e) => {
        console.error(`rebuild job ${jobId} crashed: ${redact(e instanceof Error ? e.message : String(e))}`);
      });
      return { jobId };
    },

    rebuildJob(jobId: string) {
      const j = jobs.get(jobId);
      if (!j) throw new HttpError("not_found", "no such rebuild job");
      return {
        jobId: j.jobId,
        state: j.state,
        targetDir: j.targetDir,
        digest: j.digest,
        manifestRef: j.manifestRef,
        startedAt: j.startedAt,
        ...(j.result ? { result: j.result } : {}),
      };
    },

    rebuildAbort(jobId: string) {
      const j = jobs.get(jobId);
      if (!j) throw new HttpError("not_found", "no such rebuild job");
      const live = j.state === "running";
      if (live) j.ac.abort();
      return { aborted: live };
    },

    /** Test hook: resolves when the job has finished and logged. */
    whenDone: (jobId: string): Promise<void> => jobs.get(jobId)?.done ?? Promise.resolve(),
    close() {
      for (const j of jobs.values()) if (j.state === "running") j.ac.abort();
    },
  };
}
export type WorkspaceOps = ReturnType<typeof createWorkspaceOps>;

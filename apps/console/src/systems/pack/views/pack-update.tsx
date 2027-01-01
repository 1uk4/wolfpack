"use client";
// Pack updates in one place, kept minimal. `usePackUpdate` reads the update data once; the sidebar footer shows one text button
// (Update / Reload / Updating…) and one quiet line, and names each failed machine.
import { ArrowUpCircle, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { planUpdateAll, releaseVersion, buildChanged, type UpdateRow } from "../../../shared/app/updates-model";
import { updatesDemoOn } from "../../../shared/app/updates-demo";
import { failedLine, stageLabel } from "@wolfpack/client/browser";
import { useRetryUpdate, useRunUpdate } from "../hooks";
import { answered, claimMachine, useSentLocks } from "../update-sent";
import { useAppBridge } from "../../../shared/shell/app-bridge";
import { useAppUpdateState } from "../../../shared/shell/app-update-state";
import { useFrameUpdates } from "../../../shared/shell/frame-data";
import { ReleaseNotesDialog } from "../../../shared/shell/release-notes-dialog";

const LOADED = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const EVERY_MS = 5 * 60_000;

async function fetchBuildId(): Promise<string | null> {
  if (updatesDemoOn()) return "demo-new-build";
  try {
    const res = await fetch(`/build.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { id?: unknown };
    return typeof body.id === "string" ? body.id : null;
  } catch {
    return null;
  }
}

export interface BuildCheck {
  loaded: string | null;
  load: () => Promise<string | null>;
}

let staleNow = false;
const staleSubs = new Set<() => void>();
const setStale = (v: boolean) => {
  if (staleNow === v) return;
  staleNow = v;
  staleSubs.forEach((f) => f());
};
const subscribeStale = (f: () => void) => {
  staleSubs.add(f);
  return () => void staleSubs.delete(f);
};

/** Mounted once by the shell on every paired route, whatever panels show: true once the deployed build.json names another build than the loaded one. Checked on focus and every 5 minutes; never reloads by itself. */
export function StaleBuildWatch({ build = { loaded: LOADED, load: fetchBuildId } }: { build?: BuildCheck }): ReactNode {
  const { loaded, load } = build;
  useEffect(() => {
    if (loaded === null) return;
    let live = true;
    const check = () =>
      void load().then((id) => {
        if (live && buildChanged(loaded, id)) setStale(true);
      });
    const timer = window.setInterval(check, EVERY_MS);
    window.addEventListener("focus", check);
    check();
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      setStale(false);
    };
  }, [loaded, load]);
  return null;
}

export interface PackUpdate {
  /** What the header button offers: a pack update, a new console bundle, a running update, or nothing. */
  kind: "update" | "reload" | "updating" | "retry" | null;
  /** Failed rows the hub itself runs (hubd, console): nothing can retry them from here. */
  hubFailed: boolean;
  /** Rows that are behind, failed or installing. */
  rows: UpdateRow[];
  version: string | null;
  /** Machines a sent update is still running on. */
  locked: ReadonlySet<string>;
  errors: Record<string, string>;
  updateAll: () => void;
  retry: (r: UpdateRow) => void;
  notes: (() => void) | null;
  dialog: ReactNode;
}

const key = (r: UpdateRow) => `${r.machine ?? "hub"}:${r.name}`;
/** The rejected commands of these rows' machines, one line per machine. */
const errorsOf = (u: PackUpdate, rows: readonly UpdateRow[]): string[] =>
  [...new Set(rows.map((r) => r.machine))].flatMap((m) => (m !== null && u.errors[m] ? [u.errors[m]] : []));

export function usePackUpdate(): PackUpdate {
  const { load } = useFrameUpdates();
  const runner = useRunUpdate();
  const retrier = useRetryUpdate();
  const stale = useSyncExternalStore(
    subscribeStale,
    () => staleNow,
    () => false,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<{
    component: string;
    version: string;
    title: string;
  } | null>(null);
  const all = load.status === "ready" ? load.data.components : [];
  const rows = all.filter((r) => r.available !== null || r.state === "failed" || r.state === "installing");
  const locked = useSentLocks(all, load.status === "ready");
  const plan = planUpdateAll(rows);
  // One whole-machine update.run per machine (no component: every part, as Update everything sends it), however many rows are behind.
  const run = (machine: string | null, clearFailed: boolean) => {
    const claim = machine === null ? null : claimMachine(machine, all);
    if (machine === null || claim === null) return;
    setErrors((e) => ({ ...e, [machine]: "" }));
    void (clearFailed ? retrier : runner).run({ machine }).then((o) => {
      answered(machine, claim, o.ok ? undefined : o.error.message);
      if (!o.ok) setErrors((e) => ({ ...e, [machine]: `Update failed: ${o.error.message}` }));
    });
  };
  const runAll = (list: readonly UpdateRow[], clearFailed: boolean) => new Set(list.map((r) => r.machine)).forEach((m) => run(m, clearFailed));

  const version = releaseVersion(rows);
  const first = rows.find((r) => r.available !== null);
  const busyMachines = new Set(rows.filter((r) => r.state === "installing").map((r) => r.machine));
  const free = plan.run.filter((r) => !locked.has(r.machine!) && !busyMachines.has(r.machine));
  const failedRows = rows.filter((r) => r.state === "failed");
  const retryable = failedRows.filter((r) => r.machine !== null);
  const installing = locked.size > 0 || (busyMachines.size > 0 && free.length === 0);
  const kind = installing ? "updating" : free.length > 0 ? "update" : retryable.length > 0 ? "retry" : stale ? "reload" : null;
  return {
    kind,
    hubFailed: failedRows.some((r) => r.machine === null),
    rows,
    version,
    locked,
    errors,
    updateAll: () => (kind === "retry" ? runAll(retryable, true) : runAll(free, false)),
    retry: (r) => run(r.machine, true),
    notes: first
      ? () =>
          setNotes({
            component: first.name,
            version: first.available!,
            title: `What's new: ${version ? `Wolfpack ${version}` : "this update"}`,
          })
      : null,
    dialog: notes ? <ReleaseNotesDialog component={notes.component} version={notes.version} title={notes.title} onClose={() => setNotes(null)} /> : null,
  };
}

export function PackUpdateButton({ u }: { u: PackUpdate }): ReactNode {
  if (!u.kind) {
    return u.hubFailed ? (
      <span data-testid="pack-update-failed-dot" title="Update failed" className="mr-2 size-2 shrink-0 rounded-full bg-destructive" />
    ) : null;
  }
  // Update skips failed rows (planUpdateAll), so a failure beside a ready update would otherwise be invisible while folded.
  const alsoFailed = u.kind === "update" && u.rows.some((r) => r.state === "failed");
  const label = u.kind === "update" ? "Update" : u.kind === "reload" ? "Reload" : u.kind === "retry" ? "Retry" : "Updating…";
  return (
    <>
      {alsoFailed ? <span data-testid="pack-update-failed-dot" title="An update failed" className="size-2 shrink-0 rounded-full bg-destructive" /> : null}
      <button
        type="button"
        data-testid="pack-update-button"
        aria-label={u.kind === "retry" ? "Retry failed updates" : undefined}
        disabled={u.kind === "updating"}
        aria-busy={u.kind === "updating" || undefined}
        onClick={() => (u.kind === "reload" ? window.location.reload() : u.updateAll())}
        className={`flex min-h-11 shrink-0 items-center gap-1 px-2 text-xs md:min-h-6 font-medium hover:underline disabled:pointer-events-none disabled:opacity-60 ${
          u.kind === "retry" ? "text-destructive" : "text-primary"
        }`}
      >
        {u.kind === "updating" ? <Loader2 data-spinner className="size-3 animate-spin" aria-hidden="true" /> : null}
        {label}
      </button>
    </>
  );
}

/** The machine a Pack row stands for: its host id (what /v1/updates carries in `machine`), its name, and whether the hub runs on it (hubd and console rows have no machine). */
export interface PackHost {
  id: string;
  machine?: string;
  hostsHub?: boolean;
}

const onHost = (r: UpdateRow, h: PackHost): boolean => (r.machine === null ? h.hostsHub === true : r.machine === h.id || r.machine === h.machine);

/** Rows of this machine that failed (the footer shows "update failed · Retry"). */
export function machineFailed(u: PackUpdate, host: PackHost): UpdateRow[] {
  return u.rows.filter((r) => r.state === "failed" && onHost(r, host));
}

/** Rejected Update/Retry commands on this machine's rows. */
export function machineErrors(u: PackUpdate, host: PackHost): string[] {
  return errorsOf(
    u,
    u.rows.filter((r) => onHost(r, host)),
  );
}

/** One quiet line in the sidebar footer: "0.5.2 ready · What's new", plus any problem that has no machine row. */
export function PackUpdateLine({ u, hosts }: { u: PackUpdate; hosts: readonly PackHost[] }): ReactNode {
  if (u.rows.length === 0) return null;
  const loose = u.rows.filter((r) => r.state === "failed" && !hosts.some((h) => onHost(r, h)));
  const looseErrors = errorsOf(
    u,
    u.rows.filter((r) => !hosts.some((h) => onHost(r, h))),
  );
  return (
    <div
      data-testid="pack-update-line"
      className="flex min-w-0 items-center gap-x-2 overflow-hidden whitespace-nowrap px-3 text-xs text-muted-foreground max-md:max-w-full max-md:shrink-0 max-md:pr-0"
    >
      <span>{u.version ? `${u.version} ready` : "Update ready"}</span>
      {u.notes ? (
        <button type="button" onClick={u.notes} className="min-h-11 underline hover:text-foreground md:min-h-6">
          What's new
        </button>
      ) : null}
      {loose.map((r) => (
        <span key={key(r)} className="min-w-0 truncate text-destructive">
          {r.name} · {r.machine ?? "hub"} update failed
          {r.machine !== null ? (
            <button type="button" disabled={u.locked.has(r.machine)} onClick={() => u.retry(r)} className="ml-1 min-h-11 underline md:min-h-6">
              Retry
            </button>
          ) : null}
        </span>
      ))}
      {looseErrors.map((e) => (
        <span key={e} className="min-w-0 truncate text-destructive">
          {e}
        </span>
      ))}
      {u.dialog}
    </div>
  );
}

const pill =
  "inline-flex min-h-11 items-center whitespace-nowrap rounded-sm border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 font-medium text-teal-300 hover:bg-teal-500/25 disabled:pointer-events-none disabled:opacity-50";

const PRESS_AGAIN_MS = 10_000;

/** Nothing while loading, on an error or when nothing is behind. */
export function AppUpdateRow(): ReactNode {
  const bridge = useAppBridge();
  const app = useAppUpdateState();
  // A second click does nothing until the call settles or the app reports a new state; a bridge that returns nothing gets PRESS_AGAIN_MS.
  const pressed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const release = () => {
    clearTimeout(timer.current);
    pressed.current = false;
  };
  useEffect(() => release, [app?.state]);
  const once = (act: () => Promise<unknown> | void) => {
    if (pressed.current) return;
    pressed.current = true;
    const call = act();
    if (call) void call.then(release, release);
    else timer.current = setTimeout(release, PRESS_AGAIN_MS);
  };
  if (!bridge || !app) return null;
  const label = stageLabel(app);
  // Idle, checking and updated stay quiet; a quiet background failure is hidden here (the machine row in Pack still shows it).
  if (!label || app.state === "checking" || (app.state === "failed" && app.error?.quiet)) return null;
  const text = app.state === "failed" ? failedLine(app) : label;
  return (
    <div data-testid="app-update-row" className="rounded-md border border-teal-500/30 bg-teal-500/5 px-2.5 py-2 text-xs">
      <div className="flex items-start gap-1.5 text-foreground">
        <ArrowUpCircle aria-hidden="true" className={`mt-0.5 size-3 shrink-0 ${app.state === "failed" ? "text-red-400" : "text-teal-400"}`} />
        <span>{bridge.remote ? `This app: ${text}` : text}</span>
      </div>
      {app.state === "ready" ? (
        <div className="mt-1.5 pl-[18px]">
          <button type="button" onClick={() => once(() => bridge.installUpdate?.())} className={pill}>
            Update now
          </button>
        </div>
      ) : null}
      {app.state === "failed" && bridge.checkForUpdates ? (
        <div className="mt-1.5 pl-[18px]">
          <button type="button" onClick={() => once(() => bridge.checkForUpdates?.())} className={pill}>
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

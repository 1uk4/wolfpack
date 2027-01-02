"use client";
// Pack updates in one place: `usePackUpdate` reads the update data once for the sidebar footer and the machine rows.
import { ArrowUpCircle, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { planUpdateAll, buildChanged, type UpdateRow } from "../../../shared/app/updates-model";
import { updatesDemoOn } from "../../../shared/app/updates-demo";
import { failedLine, stageLabel } from "@wolfpack/client/browser";
import { useRunUpdate } from "../hooks";
import { answered, claimMachine, useSentLocks, useSentState } from "../update-sent";
import { useAppBridge } from "../../../shared/shell/app-bridge";
import { useAppUpdateState } from "../../../shared/shell/app-update-state";
import { useFrameUpdates } from "../../../shared/shell/frame-data";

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
  /** What the footer can offer: a pack update, a new console bundle, a running update, or nothing. */
  kind: "update" | "reload" | "updating" | null;
  /** Rows that are behind, failed or installing. */
  rows: UpdateRow[];
  /** Machines a sent update is still running on. */
  locked: ReadonlySet<string>;
  /** Machines with an update sent or running. */
  busy: ReadonlySet<string>;
  /** Rejected commands, by machine. */
  errors: readonly (readonly [string, string])[];
  updateAll: () => void;
}

export function usePackUpdate(skip?: ReadonlySet<string>): PackUpdate {
  const { load } = useFrameUpdates();
  const runner = useRunUpdate();
  const stale = useSyncExternalStore(
    subscribeStale,
    () => staleNow,
    () => false,
  );
  const all = load.status === "ready" ? load.data.components : [];
  const rows = all.filter((r) => r.available !== null || r.state === "failed" || r.state === "installing");
  const locked = useSentLocks(all, load.status === "ready");
  const errors = Object.entries(useSentState()).flatMap(([id, e]) => (e.state === "error" && e.error ? [[id, e.error] as const] : []));
  const installing = new Set(rows.flatMap((r) => (r.state === "installing" && r.machine !== null ? [r.machine] : [])));
  const free = planUpdateAll(rows).run.filter((r) => !locked.has(r.machine!) && !installing.has(r.machine!) && !skip?.has(r.machine!));
  const busy = new Set([...locked, ...installing]);
  // One whole-machine update.run per machine (no component: every part, as Update everything sends it), however many rows are behind.
  const run = (machine: string) => {
    const claim = claimMachine(machine, all);
    if (claim === null) return;
    void runner.run({ machine }).then((o) => answered(machine, claim, o.ok ? undefined : `Update failed: ${o.error.message}`));
  };
  return {
    kind: free.length > 0 ? "update" : busy.size > 0 ? "updating" : stale ? "reload" : null,
    rows,
    locked,
    busy,
    errors,
    updateAll: () => new Set(free.map((r) => r.machine!)).forEach(run),
  };
}

export function PackUpdateButton({ u }: { u: Pick<PackUpdate, "kind" | "updateAll"> }): ReactNode {
  if (!u.kind) return null;
  const label = u.kind === "update" ? "Update" : u.kind === "reload" ? "Reload" : "Updating…";
  return (
    <button
      type="button"
      data-testid="pack-update-button"
      disabled={u.kind === "updating"}
      aria-busy={u.kind === "updating" || undefined}
      onClick={() => (u.kind === "reload" ? window.location.reload() : u.updateAll())}
      className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 px-2 text-xs font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-60 md:min-h-6"
    >
      {u.kind === "updating" ? <Loader2 data-spinner className="size-3 animate-spin" aria-hidden="true" /> : null}
      {label}
    </button>
  );
}

/** The machine a Pack row stands for: its host id (what /v1/updates carries in `machine`), its name, and whether the hub runs on it (hubd and console rows have no machine). */
export interface PackHost {
  id: string;
  machine?: string;
  hostsHub?: boolean;
}

const onHost = (r: UpdateRow, h: PackHost): boolean => (r.machine === null ? h.hostsHub === true : r.machine === h.id || r.machine === h.machine);

/** Rows of this machine that failed. */
export function machineFailed(u: PackUpdate, host: PackHost): UpdateRow[] {
  return u.rows.filter((r) => r.state === "failed" && onHost(r, host));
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

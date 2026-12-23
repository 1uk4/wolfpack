"use client";
// The sidebar's update notice: one card per machine that is behind a newer release or whose update failed. "my-hub: hubd 0.1.23 is
// available", several on one machine "my-hub: 2 updates available" with their names, a failed one "Update failed on my-hub". "Update now"
// opens Pack > Machines for that machine; "What's new" opens the release notes; the × hides the card until a newer version.
import { ArrowUpCircle, X } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { planUpdateAll, releaseKey, releaseVersion, type UpdateRow } from "../app/updates-model";
import { failedLine, stageLabel } from "@wolfpack/client/browser";
import { useMachineCommand } from "../../systems/updates/hooks";
import { useAppBridge } from "./app-bridge";
import { useAppUpdateState } from "./app-update-state";
import { useFrameUpdates } from "./frame-data";
import { ReleaseNotesDialog } from "./release-notes-dialog";
import { ReloadPrompt } from "./reload-prompt";

export const NOTICE_DISMISS_KEY = "wolfpack.update-notice.dismissed";

/** The rows the one card lists: everything behind, failed or installing, unless this release was dismissed (a failure always shows). */
export function noticeRows(rows: readonly UpdateRow[], dismissed: ReadonlySet<string>): UpdateRow[] {
  const shown = rows.filter((r) => r.available !== null || r.state === "failed" || r.state === "installing");
  const failed = shown.some((r) => r.state === "failed");
  return !failed && dismissed.has(releaseKey(shown)) ? [] : shown;
}

const rowLabel = (r: UpdateRow): string => `${r.name} \u00b7 ${r.machine ?? "hub"} ${r.current} \u2192 ${r.available ?? "?"}`;

function readDismissed(): Set<string> {
  try {
    const v = JSON.parse(window.localStorage.getItem(NOTICE_DISMISS_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

const pill =
  "inline-flex min-h-11 items-center whitespace-nowrap rounded-sm border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 font-medium text-teal-300 hover:bg-teal-500/25 disabled:pointer-events-none disabled:opacity-50";

/** Nothing while loading, on an error or when nothing is behind. */
function AppRow(): ReactNode {
  const bridge = useAppBridge();
  const app = useAppUpdateState();
  if (!bridge || !app) return null;
  const label = stageLabel(app);
  // Idle, checking and updated stay quiet; a quiet background failure is hidden here (the Pack machine card still shows it).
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
          <button type="button" onClick={() => bridge.installUpdate?.()} className={pill}>
            Update now
          </button>
        </div>
      ) : null}
      {app.state === "failed" && bridge.checkForUpdates ? (
        <div className="mt-1.5 pl-[18px]">
          <button type="button" onClick={() => void bridge.checkForUpdates?.()} className={pill}>
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function UpdateNotice(): ReactNode {
  return (
    <>
      <ReloadPrompt />
      <HubCards />
      <AppRow />
    </>
  );
}

function HubCards(): ReactNode {
  const { load } = useFrameUpdates();
  const command = useMachineCommand();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(readDismissed);
  const [notes, setNotes] = useState<{ component: string; version: string; title: string } | null>(null);
  if (load.status !== "ready") return null;
  const rows = noticeRows(load.data.components, dismissed);
  if (rows.length === 0) return null;
  const version = releaseVersion(rows);
  const title = version ? `Wolfpack ${version} is ready` : "Updates ready";
  const plan = planUpdateAll(rows);
  const why = new Map(plan.skipped.map((x) => [x.row, x.why]));
  const key = (r: UpdateRow) => `${r.machine ?? "hub"}:${r.name}`;
  const dismiss = () => {
    const next = new Set([...dismissed, releaseKey(rows)]);
    setDismissed(next);
    try {
      window.localStorage.setItem(NOTICE_DISMISS_KEY, JSON.stringify([...next]));
    } catch {
      /* private mode: hidden for this page only */
    }
  };
  const run = (r: UpdateRow, clearFailed: boolean) => {
    if (r.machine === null) return;
    setErrors((e) => ({ ...e, [key(r)]: "" }));
    void command
      .run({ machine: r.machine, body: { kind: "update.run", args: clearFailed ? { component: r.name, clearFailed: true } : { component: r.name } } })
      .then((o) => {
        if (!o.ok) setErrors((e) => ({ ...e, [key(r)]: `Update failed: ${o.error.message}` }));
      });
  };
  const first = rows.find((r) => r.available !== null);
  return (
    <div data-testid="update-notice" className="mb-1 flex flex-col gap-1.5">
      <div data-testid="update-card" className="relative rounded-md border border-teal-500/30 bg-teal-500/5 px-2.5 py-2 text-xs">
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          className="absolute right-0 top-0 flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3" aria-hidden="true" />
        </button>
        <div className="flex items-start gap-1.5 pr-9 text-foreground">
          <ArrowUpCircle aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-teal-400" />
          <span className="font-medium">{title}</span>
        </div>
        <ul className="mt-1 pl-[18px]">
          {rows.map((r) => (
            <li key={key(r)} data-testid="update-row" className="border-t border-white/5 py-1">
              <div className="flex items-center justify-between gap-2">
                <span className={r.state === "failed" ? "text-red-400" : "text-foreground"}>{rowLabel(r)}</span>
                {r.state === "failed" && r.machine !== null ? (
                  <button type="button" data-testid="update-retry" disabled={command.busy} onClick={() => run(r, true)} className={pill}>
                    Retry
                  </button>
                ) : null}
              </div>
              {r.state === "failed" ? <div className="text-red-400">{failedLine({})}</div> : null}
              {r.state === "installing" ? <div className="text-muted-foreground">{stageLabel({ state: "installing", progress: null })}</div> : null}
              {why.has(r) ? (
                <div data-testid="update-skip" className="text-muted-foreground">
                  {why.get(r)}
                </div>
              ) : null}
              {errors[key(r)] ? (
                <p role="alert" className="text-red-400">
                  {errors[key(r)]}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="mt-1.5 flex flex-wrap items-center gap-3 pl-[18px]">
          {plan.run.length > 0 ? (
            <button type="button" data-testid="update-all" disabled={command.busy} onClick={() => plan.run.forEach((r) => run(r, false))} className={pill}>
              Update all
            </button>
          ) : null}
          {first ? (
            <button
              type="button"
              onClick={() => setNotes({ component: first.name, version: first.available!, title: `What's new: ${title}` })}
              className="min-h-11 text-muted-foreground underline hover:text-foreground"
            >
              What's new
            </button>
          ) : null}
        </div>
      </div>
      {notes ? <ReleaseNotesDialog component={notes.component} version={notes.version} title={notes.title} onClose={() => setNotes(null)} /> : null}
    </div>
  );
}

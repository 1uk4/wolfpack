"use client";
// A machine's update channel and one machine-level mode (Off / Ask / Auto) (work-wolfpack-j5cXJoQ), ported from the old console's own-machine card: one subscription state,
// one save of channel and mode together. The machine's workerd reads and writes the file its updater reads (subscription.get / .set).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { useRunMachineUpdate, useSetSubscription, useSubscription } from "../hooks";
import { isDowngradeSwitch } from "../model/machine-update";
import { Button } from "../../../shared/ui/page";
import { Notice } from "./notice";

type Mode = "off" | "button" | "auto";
type Sub = { channel: "stable" | "main"; mode: Mode };
const MODE_LABELS: [Mode, string][] = [
  ["off", "Off"],
  ["button", "Ask"],
  ["auto", "Auto"],
];

const modeText = (m: Sub["mode"]): string => (m === "auto" ? "update automatically" : m === "off" ? "updates off" : "update on request");

/** `canAsk`: the machine is online and advertised the subscription commands. Without them the channel it reports is shown read-only. */
export function SubscriptionControl({
  machine,
  canAsk,
  writes,
  reported,
  legacy = false,
  healthy = false,
}: {
  machine: string;
  canAsk: boolean;
  writes: boolean;
  reported: string;
  /** An older worker (no bundle updater): its update.run ignores a channel, so a switch is only subscription.set. */
  legacy?: boolean;
  /** The machine's presence reports the update healthy: the stored channel may have changed, so it is read again. */
  healthy?: boolean;
}): ReactNode {
  const q = useSubscription(canAsk ? machine : null);
  const save = useNoticed(useSetSubscription());
  const install = useNoticed(useRunMachineUpdate());
  // What this card saved last wins over the read, so a second change builds on the first.
  const [saved, setSaved] = useState<Sub | null>(null);
  const inFlight = useRef(false);
  const [downgrade, setDowngrade] = useState<Sub | null>(null);
  // The machine stores a switched channel itself once healthy: read it again then, and drop what this card saved.
  useEffect(() => {
    if (!healthy) return;
    setSaved(null);
    q.refresh();
  }, [healthy]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = "flex min-h-9 flex-1 items-center justify-between gap-2";
  if (!canAsk) return <span className={`${row} text-muted-foreground`}>Update channel: {reported}</span>;
  const d = q.data;
  if (!d)
    return (
      <span role={q.error ? "alert" : "status"} className={`${row} ${q.error ? "text-destructive" : "text-muted-foreground"}`}>
        {q.error ? "Could not read the update channel" : "Reading the update channel…"}
      </span>
    );
  if (!d.managed) return <span className={`${row} text-muted-foreground`}>Updates are not managed on this machine.</span>;
  // The channel the machine reports it runs wins over what its file answered; a disagreement is said, never hidden.
  const running = reported === "main" || reported === "stable" ? reported : null;
  const disagree = !saved && running !== null && running !== d.channel;
  const cur: Sub = saved ?? { channel: running ?? d.channel, mode: d.mode };
  // A second save waits out the first: the group stays live while one is in flight, but a click during it is ignored.
  const run = (next: Sub) => {
    if (inFlight.current) return;
    inFlight.current = true;
    void save
      .run({ machine, ...next }, `Saved: ${next.channel}, ${modeText(next.mode)}.`, (r) =>
        setSaved({ channel: r.channel, mode: r.mode }),
      )
      .finally(() => {
        inFlight.current = false;
      });
  };
  // An explicit channel switch is the one act allowed to go to a lower version.
  const switchNow = (next: Sub) => {
    setDowngrade(null);
    if (legacy) return run(next); // an older worker: subscription.set as before, never update.run {channel}
    if (inFlight.current) return;
    inFlight.current = true;
    // A switch is only update.run {channel}: the machine stores the new channel itself once the new bundle is healthy (and keeps the old one on a rollback).
    void install
      .run({ machine, channel: next.channel }, `Installing the ${next.channel} version on ${machine}.`)
      .finally(() => {
        inFlight.current = false;
      });
  };
  const off = !writes;
  return (
    <>
      <label className={row}>
        Update channel
        <select
          aria-label={`Update channel for ${machine}`}
          className="min-h-11 rounded-md border border-border bg-transparent px-2 sm:min-h-9"
          value={downgrade?.channel ?? cur.channel}
          disabled={off}
          onChange={(e) => {
            const next: Sub = { ...cur, channel: e.target.value === "main" ? "main" : "stable" };
            setDowngrade(next.channel === cur.channel ? null : next); // choosing the original channel back cancels the confirm
          }}
        >
          <option value="stable">stable</option>
          <option value="main">main (testing)</option>
        </select>
      </label>
      {disagree ? <span className="basis-full text-xs text-muted-foreground">{`This machine reports ${running}, its update file says ${d.channel}.`}</span> : null}
      {downgrade ? (
        <div role="alert" className="flex basis-full flex-wrap items-center gap-2 text-sm">
          {isDowngradeSwitch(cur.channel, downgrade.channel) ? (
            <span className="text-status-attention">Switching to stable is usually a downgrade: this machine will go back to an older version.</span>
          ) : null}
          <Button onClick={() => switchNow(downgrade)}>{`Switch to ${downgrade.channel}${legacy ? "" : " and install it now"}`}</Button>
          <Button onClick={() => setDowngrade(null)}>Cancel</Button>
        </div>
      ) : null}
      <ModeRow label="Updates" value={cur.mode} disabled={off} onPick={(m) => run({ ...cur, mode: m })} />
      {!saved && !d.exists ? <span className="text-xs text-muted-foreground">not set (defaults)</span> : null}
      {save.notice ?? install.notice ? (
        <div className="order-last basis-full">
          <Notice notice={save.notice ?? install.notice} />
        </div>
      ) : null}
    </>
  );
}

/** Off / Ask / Auto for the machine: one tab stop per group (roving), arrow keys move focus, Space/Enter pick, 44px tabs on the phone. */
function ModeRow({
  label,
  value,
  disabled,
  onPick,
}: {
  label: string;
  value: Mode;
  disabled: boolean;
  onPick: (m: Mode) => void;
}): ReactNode {
  // Arrows only move focus (from the group itself, the first right-arrow lands on Off); Space / Enter on a tab select it.
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const at = MODE_LABELS.findIndex(([m]) => m === (e.target as HTMLElement).dataset.mode);
    const next = MODE_LABELS[at < 0 ? (dir > 0 ? 0 : MODE_LABELS.length - 1) : (at + dir + MODE_LABELS.length) % MODE_LABELS.length]![0];
    (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-24 text-sm">{label}</span>
      <div
        role="radiogroup"
        tabIndex={-1}
        aria-label={`Update mode for ${label}`}
        onKeyDown={key}
        className="grid grid-flow-col rounded-lg bg-muted/70 p-0.5 ring-1 ring-border/60"
      >
        {MODE_LABELS.map(([m, text]) => (
          <button
            key={m}
            type="button"
            role="radio"
            data-mode={m}
            aria-checked={value === m}
            tabIndex={m === value || false ? 0 : -1}
            disabled={disabled}
            onClick={() => onPick(m)}
            className={`min-h-11 rounded-md px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 ${value === m ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

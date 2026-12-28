"use client";
// The loop editor: schedule presets that write cron, when busy, if offline, drop after, time cap, model, a live sentence, Save / Cancel.
// Controlled (value/onChange); only the model row fetches. the detail panel, the Make-it-a-loop dialog and the New loop wizard all use it.
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "../../../shared/ui/button";
import { Switch } from "../../../shared/ui/controls";
import { cn } from "../../../shared/ui/cn";
import {
  CAP_RANGE,
  DAY_NAMES,
  DROP_RANGE,
  describeLoop,
  nextRunsPreview,
  parseCron,
  scheduleToCron,
  validateSettings,
  type LoopSettings,
  type Schedule,
} from "../model";
import { ModelRow } from "./model-row";

const field = "min-h-11 @2xl:min-h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";
const PRESETS: { kind: Schedule["kind"]; label: string }[] = [
  { kind: "daily", label: "Daily" },
  { kind: "weekdays", label: "Weekdays" },
  { kind: "minutes", label: "Every N minutes" },
  { kind: "hours", label: "Every N hours" },
  { kind: "weekly", label: "Weekly" },
  { kind: "custom", label: "Custom cron" },
];

function defaultFor(kind: Schedule["kind"], from: Schedule): Schedule {
  const time = "time" in from ? from.time : "09:00";
  switch (kind) {
    case "daily":
    case "weekdays":
      return { kind, time };
    case "minutes":
      return { kind, n: 15 };
    case "hours":
      return { kind, n: 2 };
    case "weekly":
      return { kind, days: [1], time };
    case "custom":
      return { kind, cron: scheduleToCron(from) };
  }
}

function Segmented<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: { id: T; label: string }[];
  onChange: (v: T) => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  // Radiogroup: the checked radio is the one tab stop; arrows move and check, Home/End jump.
  const onKey = (e: KeyboardEvent) => {
    const at = items.findIndex((i) => i.id === value);
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (at + 1) % items.length
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (at - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(items[to]!.id);
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
  return (
    // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the radios inside hold the roving tabindex
    <div ref={ref} role="radiogroup" aria-label={label} onKeyDown={onKey} className="inline-flex rounded-md border border-border p-0.5">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          role="radio"
          aria-checked={value === i.id}
          tabIndex={value === i.id ? 0 : -1}
          onClick={() => onChange(i.id)}
          className={cn("min-h-11 rounded px-3 text-sm @2xl:min-h-8", value === i.id ? "bg-accent text-foreground" : "text-muted-foreground")}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

function Labelled({ label, error, children }: { label: string; error?: string | undefined; children: ReactNode }): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground uppercase">{label}</span>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: number | undefined;
  onChange: (n: number) => void;
  min: number;
  max: number;
}): ReactNode {
  return (
    <input
      type="number"
      inputMode="numeric"
      aria-label={label}
      min={min}
      max={max}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))}
      className={cn(field, "w-24")}
    />
  );
}

function ScheduleFields({ s, set }: { s: Schedule; set: (s: Schedule) => void }): ReactNode {
  const time = (t: string, on: (t: string) => void) => (
    <input type="time" aria-label="Time" value={t} onChange={(e) => e.target.value && on(e.target.value)} className={cn(field, "w-28")} />
  );
  switch (s.kind) {
    case "daily":
    case "weekdays":
      return <div className="flex items-center gap-2 text-sm">at {time(s.time, (t) => set({ ...s, time: t }))}</div>;
    case "minutes":
      return (
        <div className="flex items-center gap-2 text-sm">
          every <NumberInput label="Minutes" value={s.n} min={1} max={59} onChange={(n) => set({ kind: "minutes", n })} /> minutes
        </div>
      );
    case "hours": {
      const windowed = s.from !== undefined && s.to !== undefined;
      return (
        <div className="flex flex-col gap-2 text-sm">
          <div className="flex items-center gap-2">
            every <NumberInput label="Hours" value={s.n} min={1} max={23} onChange={(n) => set({ ...s, n })} /> hours
          </div>
          <label className="flex items-center gap-2">
            <Switch
              aria-label="Only between hours"
              checked={windowed}
              onCheckedChange={(on) => set(on ? { ...s, from: 7, to: 19 } : { kind: "hours", n: s.n })}
            />
            only between
            {windowed ? (
              <>
                <NumberInput label="From hour" value={s.from} min={0} max={23} onChange={(n) => set({ ...s, from: n })} />
                and
                <NumberInput label="To hour" value={s.to} min={0} max={23} onChange={(n) => set({ ...s, to: n })} />
              </>
            ) : null}
          </label>
        </div>
      );
    }
    case "weekly":
      return (
        <div className="flex flex-col gap-2 text-sm">
          <div role="group" aria-label="Days" className="flex flex-wrap gap-1">
            {DAY_NAMES.map((d, i) => {
              const on = s.days.includes(i);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ ...s, days: on ? s.days.filter((x) => x !== i) : [...s.days, i] })}
                  className={cn(
                    "min-h-11 min-w-11 rounded-md border border-border px-2 text-sm @2xl:min-h-8 @2xl:min-w-0",
                    on ? "bg-accent" : "text-muted-foreground",
                  )}
                >
                  {d}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">at {time(s.time, (t) => set({ ...s, time: t }))}</div>
        </div>
      );
    case "custom":
      return (
        <input
          type="text"
          aria-label="Cron expression"
          spellCheck={false}
          value={s.cron}
          onChange={(e) => set({ kind: "custom", cron: e.target.value })}
          placeholder="0 8 * * 1-5"
          className={cn(field, "font-mono")}
        />
      );
  }
}

export interface LoopEditorProps {
  value: LoopSettings;
  onChange: (next: LoopSettings) => void;
  /** The saved settings; Save stays disabled while the value equals them. Omit for a new loop. */
  original?: LoopSettings;
  wolf?: string;
  tz: string;
  /** Clock for the preview and validation; defaults to now. */
  nowMs?: number;
  onSave: () => void;
  onCancel: () => void;
  busy?: boolean;
  saveLabel?: string;
  cancelLabel?: string;
  /** Keeps Save disabled for a reason outside the settings (the host has its own required fields). */
  saveDisabled?: boolean;
  /** The hub's refusal of the last save (403 owner-only, 422 validation), shown above the buttons. */
  error?: string;
}

export function LoopEditor({
  value,
  onChange,
  original,
  wolf,
  tz,
  nowMs,
  onSave,
  onCancel,
  busy = false,
  saveLabel = "Save",
  cancelLabel = "Cancel",
  saveDisabled = false,
  error,
}: LoopEditorProps): ReactNode {
  const [now] = useState(() => nowMs ?? Date.now());
  const [sched, setSched] = useState<Schedule>(() => parseCron(value.repeat));
  const v = validateSettings(value, original);
  const setSchedule = (s: Schedule) => {
    setSched(s);
    onChange({ ...value, repeat: scheduleToCron(s) });
  };
  const preview = v.problems.cron ? "" : nextRunsPreview(value.repeat, now, tz);
  const drop = value.dropAfterMinutes !== undefined;
  return (
    <form
      aria-label="Loop settings"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.valid && v.changed && !busy && !saveDisabled) onSave();
      }}
    >
      <Labelled label="Schedule" error={v.problems.cron}>
        <select
          aria-label="Schedule preset"
          value={sched.kind}
          onChange={(e) => setSchedule(defaultFor(e.target.value as Schedule["kind"], sched))}
          className={field}
        >
          {PRESETS.map((p) => (
            <option key={p.kind} value={p.kind}>
              {p.label}
            </option>
          ))}
        </select>
        <ScheduleFields s={sched} set={setSchedule} />
        {preview ? <p className="text-xs text-muted-foreground">Next: {preview}</p> : null}
      </Labelled>
      <Labelled label="When the wolf is busy">
        <Segmented
          label="When busy"
          value={value.whenBusy}
          onChange={(whenBusy) => onChange({ ...value, whenBusy })}
          items={[
            { id: "parallel", label: "Run in parallel" },
            { id: "wait", label: "Wait until idle" },
          ]}
        />
      </Labelled>
      <Labelled label="When the wolf is offline">
        <Segmented
          label="If offline"
          value={value.ifOffline}
          onChange={(ifOffline) => onChange({ ...value, ifOffline })}
          items={[
            { id: "skip", label: "Skip" },
            { id: "retry", label: "Retry" },
          ]}
        />
      </Labelled>
      <Labelled label="Drop a waiting run" error={v.problems.drop}>
        <label className="flex items-center gap-2 text-sm">
          <Switch
            aria-label="Drop after"
            checked={drop}
            onCheckedChange={(on) => {
              const { dropAfterMinutes: _drop, ...rest } = value;
              onChange(on ? { ...rest, dropAfterMinutes: 30 } : rest);
            }}
          />
          drop after
          {drop ? (
            <NumberInput
              label="Drop after minutes"
              value={value.dropAfterMinutes}
              min={DROP_RANGE.min}
              max={DROP_RANGE.max}
              onChange={(n) => onChange({ ...value, dropAfterMinutes: n })}
            />
          ) : null}
          {drop ? "minutes" : null}
        </label>
      </Labelled>
      <Labelled label="Time cap" error={v.problems.cap}>
        <div className="flex items-center gap-2 text-sm">
          <NumberInput
            label="Time cap minutes"
            value={value.durationMinutes}
            min={CAP_RANGE.min}
            max={CAP_RANGE.max}
            onChange={(n) => onChange({ ...value, durationMinutes: n })}
          />
          minutes per run
        </div>
      </Labelled>
      <Labelled label="Model">
        <ModelRow wolf={wolf} value={value.model ?? null} onChange={(model) => onChange({ ...value, model })} disabled={busy} />
      </Labelled>
      {v.valid ? (
        <p data-testid="loop-summary" className="text-sm text-muted-foreground">
          {describeLoop(value, wolf)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="loop-save-error" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button type="submit" disabled={!v.valid || !v.changed || busy || saveDisabled}>
          {saveLabel}
        </Button>
      </div>
    </form>
  );
}

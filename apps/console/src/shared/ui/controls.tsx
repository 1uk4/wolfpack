"use client";
// Switch and Slider: the one look for settings, graph and form toggles and sliders. Input and Select live in form.tsx (with Field).
import type { ComponentType, ReactNode } from "react";
import { cn } from "./cn";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  /** The accessible name; shown beside the switch when `row` is set. */
  label?: string;
  /** Label on the left, switch on the right, one line. */
  row?: boolean;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
  /** The graph-panel look: 11px muted label, optional icon, 30x18 thumb on a short spring. Always a row. */
  dense?: boolean;
  icon?: ComponentType<{ className?: string }>;
  /** Marks the settings key this switch writes (one control per key). */
  writes?: string;
}

// Motion tokens: --motion-spring collapses to 0ms under data-motion=off or reduced motion (tokens.css).
const SPRING = "transition-transform duration-(--motion-spring) ease-(--ease-spring)";

function DenseSwitch({ checked, onCheckedChange, label, disabled, icon: Icon, writes }: SwitchProps): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-writes={writes}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className="flex min-h-11 w-full items-center gap-2 text-left md:min-h-7"
    >
      {Icon && <Icon className={`size-3.5 shrink-0 ${checked ? "text-foreground" : "text-muted-foreground"}`} />}
      <span className="min-w-0 flex-1 text-[11px] leading-tight text-muted-foreground">{label}</span>
      <span
        aria-hidden
        className={`relative h-[18px] w-[30px] shrink-0 rounded-full ring-1 ring-border/60 transition-colors duration-(--motion-base) ${checked ? "bg-primary" : "bg-muted"}`}
      >
        <span
          className={`absolute left-[2px] top-[2px] size-[14px] rounded-full bg-background shadow ${SPRING}`}
          style={{ transform: `translateX(${checked ? 12 : 0}px)` }}
        />
      </span>
    </button>
  );
}

/** A button with role="switch": 36x20 track, 16px thumb, 44px hit area on a phone. */
export function Switch(props: SwitchProps): ReactNode {
  if (props.dense) return <DenseSwitch {...props} />;
  const { checked, onCheckedChange, label, row = false, disabled, className, id, ...rest } = props;
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-label={rest["aria-label"] ?? label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "inline-flex min-h-(--hit) min-w-(--hit) items-center justify-center gap-2 outline-none disabled:opacity-50 focus-visible:[&_[data-track]]:border-ring md:min-h-6",
        row && "w-full justify-between text-left text-sm",
        className,
      )}
    >
      {row && label ? <span className="min-w-0 flex-1 text-foreground">{label}</span> : null}
      <span
        data-track
        aria-hidden="true"
        className={cn(
          "flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent p-0.5 transition-colors duration-(--motion-base)",
          checked ? "bg-primary" : "bg-muted",
        )}
      >
        <span className={cn("size-4 rounded-full bg-foreground transition-transform duration-(--motion-base)", checked && "translate-x-4")} />
      </span>
    </button>
  );
}

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** The shown value; default is the number. */
  format?: (value: number) => string;
  disabled?: boolean;
  /** The graph-panel look: 11px muted label line, `.graph-range` track, native onChange, dims when disabled. */
  dense?: boolean;
  /** The shown value text, overriding `format`. */
  display?: string;
  /** Screen-reader text for the value when the number alone is not meaningful. */
  valueText?: string;
}

/** `onInput` carries the value (a range fires it on every move, as React's onChange does); the empty `onChange` only marks the input as controlled.
 * Label and value on one line, the range below (rule 3). 14px thumb, 4px track, 44px hit area on touch: see `.wp-range` in globals.css. */
export function Slider({ label, value, min, max, step = 1, onChange, format, disabled, dense = false, display, valueText }: SliderProps): ReactNode {
  if (dense) {
    return (
      <label className={`flex flex-col gap-0.5${disabled ? " opacity-40" : ""}`}>
        <span className="flex items-center justify-between text-[11px] text-muted-foreground">
          {label}
          <span className="tabular-nums">{display ?? (format ? format(value) : value)}</span>
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={valueText}
          onInput={(e) => onChange(Number(e.currentTarget.value))}
          onChange={() => {}}
          className="graph-range"
        />
      </label>
    );
  }
  return (
    <div className="flex flex-col">
      <div data-slider-head className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-foreground">{label}</span>
        <span className="text-muted-foreground tabular-nums">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        aria-label={label}
        className="wp-range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onInput={(e) => onChange(Number(e.currentTarget.value))}
        onChange={() => {}}
      />
    </div>
  );
}

"use client";
// The small building blocks every Settings section is made of: a titled row with a control on the right, and the controls themselves.
import { CircleAlert } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { refusalText } from "../../../shared/app/refusal";
import { BrailleSpinner } from "../../../shared/ui/braille-spinner";
import { cn } from "../../../shared/ui/cn";

export const OFFLINE_NOTE = "Offline: settings can only be changed when the hub is reachable.";

export function OfflineNote({ offline }: { offline: boolean }): ReactNode {
  if (!offline) return null;
  return (
    <p role="status" className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
      {OFFLINE_NOTE}
    </p>
  );
}

export function SectionTitle({ children }: { children: ReactNode }): ReactNode {
  return <h2 className="px-(--gutter,1rem) pb-2 text-sm font-medium text-foreground">{children}</h2>;
}

interface RowProps {
  label: string;
  hint?: ReactNode;
  pending?: boolean;
  error?: string | null;
  dimmed?: boolean;
  children: ReactNode;
}

export function SettingsRow({ label, hint, pending, error, dimmed, children }: RowProps): ReactNode {
  return (
    <div data-row={label} className={cn("min-h-[42px] border-t border-border px-3.5 py-2 first:border-t-0", dimmed && "opacity-50")}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 @xs:flex-nowrap">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-foreground [overflow-wrap:anywhere]">{label}</div>
          {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {pending ? <BrailleSpinner label="Saving" /> : null}
          {children}
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-1 flex items-center gap-1 text-xs text-destructive">
          <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      ) : null}
    </div>
  );
}

const FIELD = "rounded-md border border-input bg-transparent px-2 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-50";

interface CommitInputProps {
  saved: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  inputMode?: "text" | "numeric" | "decimal";
  onCommit: (text: string) => void | Promise<unknown>;
}

/** A text field that saves when it loses focus or Enter is pressed, and then shows what was actually stored. */
export function CommitInput({ saved, label, placeholder, disabled, inputMode, onCommit }: CommitInputProps): ReactNode {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = async (raw: string) => {
    const text = raw.trim();
    if (text === saved) {
      setDraft(null);
      return;
    }
    try {
      await onCommit(text);
    } finally {
      setDraft(null);
    }
  };
  return (
    <input
      type="text"
      aria-label={label}
      value={draft ?? saved}
      placeholder={placeholder}
      disabled={disabled}
      inputMode={inputMode}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => void finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
      className={cn(FIELD, "h-11 w-40 md:h-9")}
    />
  );
}

export function Toggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (next: boolean) => void }): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="inline-flex min-h-11 min-w-11 items-center justify-center disabled:opacity-50"
    >
      <span className={cn("flex h-5 w-9 items-center rounded-full p-0.5 transition-colors", on ? "bg-muted-foreground" : "bg-muted")}>
        <span className={cn("size-4 rounded-full bg-foreground transition-transform", on && "translate-x-4")} />
      </span>
    </button>
  );
}

export function SelectBox({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  disabled?: boolean;
  onChange: (value: string) => void;
}): ReactNode {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={cn(FIELD, "h-11 md:h-9")}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Pending and error state kept per row, for a section whose rows save on their own. */
export function useRowSaves() {
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const run = useCallback(async (row: string, fn: () => Promise<unknown>): Promise<boolean> => {
    setPending((p) => ({ ...p, [row]: true }));
    setErrors((e) => {
      const { [row]: _gone, ...rest } = e;
      return rest;
    });
    try {
      await fn();
      setPending((p) => ({ ...p, [row]: false }));
      return true;
    } catch (e) {
      setPending((p) => ({ ...p, [row]: false }));
      setErrors((all) => ({ ...all, [row]: refusalText(e) }));
      return false;
    }
  }, []);
  const fail = useCallback((row: string, text: string) => {
    setPending((p) => ({ ...p, [row]: false }));
    setErrors((e) => ({ ...e, [row]: text }));
  }, []);
  return { pending: (row: string) => pending[row] === true, error: (row: string) => errors[row] ?? null, run, fail };
}

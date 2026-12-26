"use client";
// Form controls: 16px and 44px tall on a phone (no iOS zoom), compact from md. No outline ring; focus changes the border colour.
import {
  createContext,
  forwardRef,
  useContext,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cn } from "./cn";
import { Switch as SharedSwitch } from "./controls";

interface FieldCtx {
  id: string;
  describedBy?: string;
  invalid: boolean;
}
const FieldContext = createContext<FieldCtx | null>(null);

/** A label with a control, optional hint and error. The control inside picks up id, aria-describedby and aria-invalid. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined;
  return (
    <FieldContext.Provider value={{ id, describedBy, invalid: Boolean(error) }}>
      <div className={cn("flex flex-col gap-1", className)}>
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {children}
        {hint ? (
          <p id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </p>
        ) : null}
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

const CONTROL =
  "w-full min-h-11 rounded-md border border-input bg-background px-3 text-base text-foreground placeholder:text-muted-foreground outline-none focus:border-ring disabled:opacity-50 aria-[invalid=true]:border-destructive md:min-h-9 md:text-sm";

function useAria(props: { id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling" }) {
  const f = useContext(FieldContext);
  return {
    id: props.id ?? f?.id,
    "aria-describedby": props["aria-describedby"] ?? f?.describedBy,
    "aria-invalid": props["aria-invalid"] ?? (f?.invalid ? true : undefined),
  };
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} {...props} {...useAria(props)} className={cn(CONTROL, className)} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} {...props} {...useAria(props)} className={cn(CONTROL, "py-2 md:min-h-20", className)} />;
});

/** A native select, styled like Input. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...props }, ref) {
  return <select ref={ref} {...props} {...useAria(props)} className={cn(CONTROL, className)} />;
});

/** A button with role="switch" (the shared one in controls.tsx). Pass aria-label or wrap it in a Field label. */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  className,
  ...rest
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  id?: string;
}): ReactNode {
  const f = useContext(FieldContext);
  return (
    <SharedSwitch
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={className}
      id={rest.id ?? f?.id}
      aria-label={rest["aria-label"]}
    />
  );
}

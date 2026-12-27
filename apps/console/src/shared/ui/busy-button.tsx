"use client";
// A Button for submit-style actions: while `busy` it is disabled, aria-busy and shows a spinner before its label. Pair with useBusyAction.
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "./button";

export function BusyButton({ busy, children, disabled, ...props }: ButtonProps & { busy: boolean }): ReactNode {
  return (
    <Button {...props} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy ? <Loader2 data-testid="busy-spinner" className="animate-spin" /> : null}
      {children}
    </Button>
  );
}

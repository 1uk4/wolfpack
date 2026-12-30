"use client";
import type { ReactNode } from "react";
import { Chip } from "../../../../shared/ui/page";
import { NOT_PROTECTED, SIGN_IN_NOT_PROTECTED } from "../../model/connections";

export const PRIMARY =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50";
export const INPUT = "min-h-11 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-sm";
export const HINT = "text-xs text-muted-foreground";

export function LinkButton({ href, children, primary }: { href: string; children: ReactNode; primary?: boolean }): ReactNode {
  return (
    <a href={href} className={primary ? PRIMARY : "inline-flex min-h-11 items-center justify-center rounded-md border border-border px-3 text-sm"}>
      {children}
    </a>
  );
}

export function NotProtected({ signIn }: { signIn?: boolean }): ReactNode {
  return (
    <div className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
      <Chip tone="warn">Not protected</Chip>
      <p>
        <span className="sr-only">Not protected. </span>
        {signIn ? SIGN_IN_NOT_PROTECTED : NOT_PROTECTED}
      </p>
    </div>
  );
}

export function Alert({ title, children }: { title: string; children?: ReactNode }): ReactNode {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-destructive px-3.5 py-3 text-sm">
      <b className="text-destructive">{title}</b>
      {children}
    </div>
  );
}

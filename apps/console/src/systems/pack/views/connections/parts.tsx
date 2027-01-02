"use client";
import { Loader2 } from "lucide-react";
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

export function NotProtected({ signIn, keptBy }: { signIn?: boolean; keptBy?: string }): ReactNode {
  return (
    <div className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
      <Chip tone="warn">Not protected</Chip>
      {keptBy ? (
        <p>
          The {signIn ? "sign-in" : "key"} is kept by {keptBy}.
        </p>
      ) : null}
      <p>
        <span className="sr-only">Not protected. </span>
        {signIn ? SIGN_IN_NOT_PROTECTED : NOT_PROTECTED}
      </p>
    </div>
  );
}

export function PrivateWarning({ url, sends = "key", children }: { url: string; sends?: "key" | "sign-in"; children?: ReactNode }): ReactNode {
  const { origin, protocol } = new URL(url);
  return (
    <Alert title="This service is on your own network. This wolf will be able to send requests to it.">
      <p className="[overflow-wrap:anywhere]">
        <bdi>{origin}</bdi>
      </p>
      {protocol === "http:" ? <p>This address uses plain http, so the {sends} travels unencrypted.</p> : null}
      {children}
    </Alert>
  );
}

export const focusOnShow = (el: HTMLElement | null): void => {
  const at = el?.ownerDocument.activeElement;
  if (!at || at === el?.ownerDocument.body) el?.focus();
};

export function PrimaryButton({
  busy,
  busyText,
  disabled,
  onClick,
  children,
}: {
  busy: boolean;
  busyText: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined} className={`${PRIMARY} gap-1`}>
      {busy ? <Loader2 data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}
      {busy ? busyText : children}
    </button>
  );
}

export function Alert({ title, children, id, focus }: { title: string; children?: ReactNode; id?: string; focus?: boolean }): ReactNode {
  return (
    <div
      role="alert"
      id={id}
      ref={focus ? focusOnShow : undefined}
      tabIndex={focus ? -1 : undefined}
      className="flex flex-col items-start gap-2 rounded-xl border border-destructive px-3.5 py-3 text-sm"
    >
      <b className="text-destructive">{title}</b>
      {children}
    </div>
  );
}

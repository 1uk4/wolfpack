"use client";
import type { ReactNode } from "react";
import { Chip } from "../../../../shared/ui/page";
import { NOT_PROTECTED } from "../../model/connections";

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

export function NotProtected(): ReactNode {
  return (
    <div className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
      <Chip tone="warn">Not protected</Chip>
      <p>
        <span className="sr-only">Not protected. </span>
        {NOT_PROTECTED}
      </p>
    </div>
  );
}

export function PrivateWarning({ url, children }: { url: string; children?: ReactNode }): ReactNode {
  const { origin, protocol } = new URL(url);
  return (
    <Alert title="This service is on your own network. This wolf will be able to send requests to it.">
      <p className="[overflow-wrap:anywhere]">
        <bdi>{origin}</bdi>
      </p>
      {protocol === "http:" ? <p>This address uses plain http, so the key travels unencrypted.</p> : null}
      {children}
    </Alert>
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

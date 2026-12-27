"use client";
import type { ReactNode } from "react";

/** The result line under a Pack action: plain text for success, an alert for a failure. */
export function Notice({ notice, inset = false }: { notice: { ok: boolean; text: string } | null; inset?: boolean }): ReactNode {
  if (!notice) return null;
  return (
    <p
      role={notice.ok ? "status" : "alert"}
      className={`${inset ? "min-h-[42px] border-t border-border px-3.5 py-2" : "px-4 pt-2"} text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}
    >
      {notice.text}
    </p>
  );
}

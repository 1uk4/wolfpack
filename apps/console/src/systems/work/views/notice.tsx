"use client";
import type { ReactNode } from "react";

/** The result of the last action: the hub's answer in plain words (green on success, red on a refusal). */
export function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
  if (!notice) return null;
  return (
    <p
      role={notice.ok ? "status" : "alert"}
      className={`px-4 pt-2 text-sm ${notice.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
    >
      {notice.text}
    </p>
  );
}

"use client";
import type { ReactNode } from "react";

/** The result line under a Pack action: plain text for success, an alert for a failure. */
export function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
	if (!notice) return null;
	return (
		<p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}>
			{notice.text}
		</p>
	);
}

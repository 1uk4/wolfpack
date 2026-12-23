"use client";
// "New console is live · Reload": shown when the deployed build.json names a different build than the one loaded. Checked on focus
// and every 5 minutes. Never reloads by itself; the owner taps Reload.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { updatesDemoOn } from "../app/updates-demo";
import { buildChanged } from "../app/updates-model";

const LOADED = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const EVERY_MS = 5 * 60_000;

async function fetchBuildId(): Promise<string | null> {
  if (updatesDemoOn()) return "demo-new-build";
  try {
    const res = await fetch(`/build.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { id?: unknown };
    return typeof body.id === "string" ? body.id : null;
  } catch {
    return null;
  }
}

export function ReloadPrompt({ loaded = LOADED, load = fetchBuildId }: { loaded?: string | null; load?: () => Promise<string | null> }): ReactNode {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (loaded === null) return;
    let live = true;
    const check = () =>
      void load().then((id) => {
        if (live && buildChanged(loaded, id)) setStale(true);
      });
    const timer = window.setInterval(check, EVERY_MS);
    window.addEventListener("focus", check);
    check();
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [loaded, load]);
  if (!stale) return null;
  return (
    <div
      data-testid="reload-prompt"
      className="mb-1 flex items-center justify-between gap-2 rounded-md border border-teal-500/30 bg-teal-500/5 px-2.5 py-1.5 text-xs text-foreground"
    >
      <span>New console is live</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex min-h-11 items-center rounded-sm border border-teal-500/40 bg-teal-500/15 px-2 font-medium text-teal-300 hover:bg-teal-500/25"
      >
        Reload
      </button>
    </div>
  );
}

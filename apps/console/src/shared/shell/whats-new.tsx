"use client";
// What's New on open: after an update the release notes of the running release show once. The first run only remembers the version; a
// rollback, a dev build and the same version show nothing. The version is the hub's (the updates view), remembered per browser.
import { compareVersions, isDevVersion } from "@wolfpack/client/browser";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useFrameUpdates } from "./frame-data";
import { ReleaseNotesDialog } from "./release-notes-dialog";

export const WHATS_NEW_KEY = "wolfpack.whatsnew.seen.hub";

type Store = Pick<Storage, "getItem" | "setItem">;

/** True when the notes are due. First run stores the version silently; a rollback is left alone so the next update still compares to the higher one. */
export function checkWhatsNew(store: Store, running: string): boolean {
  let seen: string | null = null;
  try {
    seen = store.getItem(WHATS_NEW_KEY);
  } catch {
    return false;
  }
  if (seen === null) {
    markSeen(store, running);
    return false;
  }
  return running !== "0.0.0" && !isDevVersion(running) && compareVersions(running, seen) === 1;
}

export function markSeen(store: Store, version: string): void {
  try {
    store.setItem(WHATS_NEW_KEY, version);
  } catch {
    /* storage unavailable: it may show again next time */
  }
}

/** Mounted once by the shell. */
export function WhatsNew(): ReactNode {
  const { load } = useFrameUpdates();
  const running = load.status === "ready" ? (load.data.components.find((c) => c.machine === null && c.name === "hubd")?.current ?? null) : null;
  const [open, setOpen] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    if (!running || checked === running) return;
    setChecked(running);
    if (checkWhatsNew(window.localStorage, running)) setOpen(running);
  }, [running, checked]);
  if (!open) return null;
  return (
    <ReleaseNotesDialog
      component="hubd"
      version={open}
      title={`What's new in Wolfpack ${open}`}
      onClose={() => {
        markSeen(window.localStorage, open);
        setOpen(null);
      }}
    />
  );
}

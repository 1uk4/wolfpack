"use client";
// The frame's one data seam (F17e-4). Everything the shell chrome reads (the thread list, which wolves are online, what needs the owner)
// comes through the hooks below, and nothing else in the sidebar or the bell imports a loader or an api. F17f's switch to React Query
// changes this file only; the return shapes (Load<T>) stay.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRuntime } from "../app/app";
import type { SlotProps } from "../manifest";
import { PREF_KEYS } from "../prefs/keys";
import { useSlotViews } from "../slots";
import { loadOf, useServiceQuery, type Load } from "../query/hooks";
import { queries as frameQueries, type FrameWolf } from "../query/frame-service";
import { NEEDS_YOU_TOPIC } from "../query/needs-you-service";
import { useNeedsYou, type NeedsYouList } from "../query/needs-you-hooks";
import type { UpdatesView } from "../sdk";
import { createSettingsWriter, sharedThreadApi, type ThreadApi } from "../../systems/thread/api";
import { createBrowserEnv } from "../../systems/thread/model/dictation";
import { createWarmMinter } from "../../systems/thread/model/warm-minter";
import type { ComposerDeps } from "../../systems/thread/views/thread-page";
import { useThreadGit } from "../../systems/thread/hooks";
import { gitLabel } from "../../systems/thread/model/thread-meta";
import { createPrefCell, type PrefCell } from "../../systems/graph/api/prefs";
import { hasWolfPrefs, NO_WOLF_PREFS, OLD_PINS_KEY, oldPinsOf, wolfPrefsOf, type WolfPrefs } from "./wolf-prefs";

const oldPins = () => {
  try {
    return oldPinsOf(window.localStorage.getItem(OLD_PINS_KEY));
  } catch {
    return null;
  }
};
const forgetOldPins = () => {
  try {
    window.localStorage.removeItem(OLD_PINS_KEY);
  } catch {
    /* private mode */
  }
};

export { usePush as useFramePush, usePushStatus as useFramePushStatus, usePushCalls as useFramePushCalls } from "../query/push-hooks";
export { NEEDS_YOU_TOPIC };
export type { FrameWolf };

type Reload = () => Promise<void>;

/** Every thread, newest data on a thread event. */
export function useFrameThreads(): { load: Load<AnyThreadSummary[]>; reload: Reload } {
  const q = useServiceQuery(frameQueries.threads(useRuntime().client.api));
  return { load: loadOf(q), reload: q.refresh };
}

/** The wolves and whether each is online, for the dots beside the thread groups. */
export function useFramePresence(): { load: Load<FrameWolf[]>; reload: Reload } {
  const q = useServiceQuery(frameQueries.presence(useRuntime().client.api));
  return { load: loadOf(q), reload: q.refresh };
}

/** What waits for the owner (cards, approvals, conflicts). */
export function useFrameNeedsYou(): { load: Load<NeedsYouList>; /** ISO time of the data. */ updatedAt: string | null; reload: Reload } {
  const q = useNeedsYou();
  return { load: loadOf(q), updatedAt: q.updatedAt, reload: q.refresh };
}

/** The thread api: the v1 SDK adapter. */
export function useFrameThreadApi(): ThreadApi {
  const rt = useRuntime();
  return useMemo(() => sharedThreadApi(rt.client.api), [rt]);
}

/** What a composer needs beyond the thread api: draft storage (hub pref), thread settings, and dictation with its warm speech-to-text token (the SDK's stt.token). */
export function useFrameComposerDeps(): ComposerDeps {
  const rt = useRuntime();
  return useMemo<ComposerDeps>(() => {
    const write = createSettingsWriter(rt.client.api);
    const mintToken = async () => (await rt.client.api.stt.token()).token;
    const warm = createWarmMinter(mintToken);
    return {
      draftPort: {
        read: async () => (await rt.client.prefs.read(PREF_KEYS.composerDrafts)).value,
        write: (v) => rt.client.prefs.write(PREF_KEYS.composerDrafts, v),
      },
      updateSettings: (id, patch) => write(id, patch),
      dictationEnv: createBrowserEnv({ mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh }),
    };
  }, [rt]);
}

/** The first enabled view a system contributes to a sidebar slot. */
export function useFrameSlot<K extends keyof SlotProps>(slot: K) {
  return useSlotViews(useRuntime().client.prefs, slot)[0];
}

/**
 * Which wolves the owner pinned or moved to the Den, kept in the hub pref `console.sidebar` (key `wolfPrefs`, merged over what else
 * the pref holds). `save` shows the change at once and writes it behind; a hub that cannot be read or written leaves it for this page only.
 */
export function useFrameWolfPrefs(): { prefs: WolfPrefs; save: (next: WolfPrefs) => void } {
  const rt = useRuntime();
  const cell = useMemo<PrefCell | null>(() => (rt.client.prefs ? createPrefCell(rt.client.prefs, PREF_KEYS.sidebar) : null), [rt]);
  const [prefs, setPrefs] = useState<WolfPrefs>(NO_WOLF_PREFS);
  useEffect(() => {
    let live = true;
    cell?.load().then(
      (stored) => {
        if (!live) return;
        // First run on the hub: the old console kept pins in this browser. Move them over once, then forget them.
        const old = hasWolfPrefs(stored) ? null : oldPins();
        if (old) {
          setPrefs(old);
          void cell
            .update((s) => ({ ...(typeof s === "object" && s !== null ? s : {}), wolfPrefs: old }))
            .then(
              () => forgetOldPins(),
              () => undefined,
            );
          return;
        }
        setPrefs(wolfPrefsOf(stored));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [cell]);
  const save = useCallback(
    (next: WolfPrefs) => {
      setPrefs(next);
      void cell?.update((stored) => ({ ...(typeof stored === "object" && stored !== null ? stored : {}), wolfPrefs: next }));
    },
    [cell],
  );
  return { prefs, save };
}

/** Asks whether a thread can still be opened: false when it was removed (404); any other failure rejects. */
export function useFrameThreadExists(): (id: string) => Promise<boolean> {
  const rt = useRuntime();
  return useCallback(
    async (id) => {
      try {
        await rt.client.api.threads.get({ path: { id }, query: { limit: 1 } });
        return true;
      } catch (e) {
        if ((e as { status?: number } | null)?.status === 404) return false;
        throw e;
      }
    },
    [rt],
  );
}

/** Close, reopen or remove a feature thread. Each rejects with the server's message. */
export function useFrameThreadActions(): {
  close: (id: string) => Promise<void>;
  reopen: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
} {
  const rt = useRuntime();
  return useMemo(() => {
    const api = sharedThreadApi(rt.client.api);
    const change = async (id: string, patch: { closed: boolean }) => {
      if (!api.update) throw new Error("This source cannot change threads.");
      await api.update(id, patch);
    };
    return {
      close: (id) => change(id, { closed: true }),
      reopen: (id) => change(id, { closed: false }),
      remove: async (id) => {
        if (!api.remove) throw new Error("This source cannot remove threads.");
        await api.remove(id);
      },
    };
  }, [rt]);
}

/** The thread's git line for the pane header (`branch ↑ahead ↓behind • changed`), from GET /v1/threads/:id/git. Null while loading, without a worktree, or when the thread is unknown. */
export function useFrameThreadGit(threadId: string): { label: string } | null {
  const row = useThreadGit(threadId).data ?? null;
  return row === null || "worktree" in row ? null : { label: gitLabel(row) };
}

/** What is behind a newer release, for the sidebar's update notice. */
export function useFrameUpdates(): { load: Load<UpdatesView> } {
  const load = loadOf(useUpdates());
  return { load: updatesDemoOn() ? { status: "ready", data: UPDATES_DEMO, asOf: null } : load };
}

// ---- F17e-4c: update cards, release notes, what's new (all through the updates system's existing api) ----
import { UPDATES_DEMO, updatesDemoOn } from "../app/updates-demo";
import { ranCommand } from "../app/command-result";
import { useWritesEnabled } from "../app/app";
import { useNotes, useUpdates, type NotesView } from "../../systems/updates/hooks";

/** "Update now" for one component on one machine: the same machine command the Updates page sends. Rejects with plain words. */
export function useFrameUpdateNow(): { canWrite: boolean; start: (machine: string, component: string) => Promise<void> } {
  const rt = useRuntime();
  const canWrite = useWritesEnabled();
  const start = useCallback(
    async (machine: string, component: string) => {
      await ranCommand(rt.client.api.machines.command({ path: { id: machine }, body: { kind: "update.run", args: { component } } }));
    },
    [rt],
  );
  return { canWrite, start };
}

/** The release notes of one release; idle until `want` is set. */
export function useFrameReleaseNotes(want: { component: string; version: string } | null): { load: Load<NotesView> } {
  return { load: loadOf(useNotes(want)) };
}

"use client";
// The desktop app's `window.wolfpack.app` bridge (the preload API of apps/desktop), present only when the app runs its own runtime.
// Every call answers `{ ok }` or `{ ok:false, error }`; the API key goes in and never comes back. In a browser there is no bridge: the hook gives null
// and the desktop groups hide. Additive next to electron-chrome.ts (which reads the platform and zoom from the same `window.wolfpack`).
import { createContext, useContext, useEffect, useState } from "react";

export interface BridgeResult {
  ok: boolean;
  error?: string;
  /** The owner said Cancel in the native confirm: not an error. */
  cancelled?: boolean;
  /** Shown with a success, e.g. when memory tidying waits for the next launch. */
  note?: string;
}
export interface UpdateChannelState {
  available: boolean;
  channel: "stable" | "main";
  /** Remote mode / dev build: why the switch is hidden. */
  note?: string;
  /** Shown after picking stable while running a main build. */
  returnNote?: string;
}
export interface AppBridge {
  /** True when the window shows another machine's console: the bridge then carries only the update calls; folders, key and reset are absent. */
  remote?: boolean;
  folders(): Promise<{ state: string; wolves: string; logs?: string }>;
  showFolder(name: "state" | "wolves" | "logs"): Promise<BridgeResult>;
  loginItem: {
    get(): Promise<{ openAtLogin: boolean; needsApproval: boolean }>;
    set(on: boolean): Promise<{ openAtLogin: boolean; needsApproval: boolean; error?: string }>;
  };
  changeKey(key: string): Promise<BridgeResult>;
  copyDiagnostics(): Promise<BridgeResult>;
  reset(): Promise<BridgeResult>;
  /** The stable/main switch for the app's own updater; older apps lack it. */
  updateChannel?: {
    get(): Promise<UpdateChannelState>;
    set(channel: "stable" | "main"): Promise<UpdateChannelState & BridgeResult>;
    checkMain(): Promise<{ ahead: string | null; upToDate: boolean; error?: string }>;
  };
  /** Stops the wolves, moves Chromium cache folders to the Trash and relaunches (older apps lack it). */
  resetAppUi?(): Promise<BridgeResult>;
  /** Ask the app's updater now. Older apps lack it. */
  checkForUpdates?(): Promise<BridgeResult>;
  /** Pushes every updater step (raw JSON; the downloaded step also has status:"downloaded"); returns the unsubscribe. */
  onUpdateStatus?(cb: (s: { type: string; status?: string; [k: string]: unknown }) => void): () => void;
  /** The last updater step, or null: seeds a window opened mid-download. */
  getUpdateState?(): Promise<{ type: string; status?: string; [k: string]: unknown } | null>;
  /** Quit and install the staged update. */
  installUpdate?(): void | Promise<unknown>;
}

/** Tests provide a bridge (or null) here; undefined means "read window". */
export const AppBridgeContext = createContext<AppBridge | null | undefined>(undefined);

export const readAppBridge = (): AppBridge | null =>
  typeof window === "undefined" ? null : ((window as unknown as { wolfpack?: { app?: AppBridge } }).wolfpack?.app ?? null);

export function useAppBridge(): AppBridge | null {
  const ctx = useContext(AppBridgeContext);
  const [found, setFound] = useState<AppBridge | null>(null);
  useEffect(() => setFound(readAppBridge()), []);
  return ctx === undefined ? found : ctx;
}

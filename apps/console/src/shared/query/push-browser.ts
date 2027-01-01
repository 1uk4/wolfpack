import { desktopBridge } from "../shell/electron-chrome";
import type { TabLocks } from "../shell/tab-claim";
import type { PushBrowser, PushState } from "./push-service";

export const PUSH_SAVED_KEY = "wolfpack.push.endpoint";
const PUSH_RESENT_KEY = "wolfpack.push.resent";
/** Dev only (`next dev`): localStorage "wolfpack.dev.pushDemo" = hidden | loading | failed | install | blocked | unavailable | off | on | on-error | prompt. */
export const PUSH_DEMO_KEY = "wolfpack.dev.pushDemo";

const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function pushDemo(): PushState | null {
  if (process.env.NODE_ENV === "production") return null;
  const v = storage()?.getItem(PUSH_DEMO_KEY);
  if (v === "on-error") return { kind: "on", lastError: "the push service answered 403" };
  const kinds = ["hidden", "loading", "failed", "install", "blocked", "unavailable", "off", "on"] as const;
  const kind = kinds.find((k) => k === v);
  return kind ? { kind } : null;
}

export function pushDemoPrompt(): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return storage()?.getItem(PUSH_DEMO_KEY) === "prompt" ? "Question: Pick a name" : null;
}

const remembered = (key: string): PushBrowser["saved"] => ({
  get: () => storage()?.getItem(key) ?? null,
  set: (v) => {
    try {
      if (v === null) storage()?.removeItem(key);
      else storage()?.setItem(key, v);
    } catch {}
  },
});

const registration = async (): Promise<ServiceWorkerRegistration | undefined> => navigator.serviceWorker.getRegistration();

export function pushBrowser(): PushBrowser {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const ua = nav?.userAgent ?? "";
  const win = typeof window === "undefined" ? undefined : window;
  return {
    desktop: desktopBridge() !== undefined,
    ios: /iPhone|iPad|iPod/.test(ua) || (nav?.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1),
    installed: win?.matchMedia?.("(display-mode: standalone)").matches === true || (nav as { standalone?: boolean } | undefined)?.standalone === true,
    supported: !!nav && "serviceWorker" in nav && !!win && "PushManager" in win && typeof Notification !== "undefined",
    permission: () => (typeof Notification === "undefined" ? "default" : Notification.permission),
    requestPermission: () => Notification.requestPermission(),
    subscription: async () => (await registration())?.pushManager.getSubscription() ?? null,
    subscribe: async (applicationServerKey) => {
      const r = await registration();
      if (!r) throw new Error("The app is still being set up. Reload and try again.");
      return r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    },
    saved: remembered(PUSH_SAVED_KEY),
    resent: remembered(PUSH_RESENT_KEY),
    ...(nav?.locks ? { locks: nav.locks as TabLocks } : {}),
  };
}

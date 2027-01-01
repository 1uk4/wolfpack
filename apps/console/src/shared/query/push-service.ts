import type { QueryKey } from "@tanstack/react-query";
import type { Answer, Api } from "../sdk";
import type { TabLocks } from "../shell/tab-claim";
import type { MutationDef, QueryDef } from "./hooks";

export type PushStatus = Answer<Api["push"]["status"]>;

interface Remembered {
  get(): string | null;
  set(endpoint: string | null): void;
}

export interface PushSubscriptionLike {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer | null };
  toJSON(): { keys?: Record<string, string> };
  unsubscribe(): Promise<unknown>;
}

export interface PushBrowser {
  desktop: boolean;
  ios: boolean;
  installed: boolean;
  supported: boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  subscription(): Promise<PushSubscriptionLike | null>;
  subscribe(applicationServerKey: Uint8Array<ArrayBuffer>): Promise<PushSubscriptionLike>;
  saved: Remembered;
  resent: Remembered;
  locks?: Pick<TabLocks, "request">;
}

export interface PushDevice {
  permission: NotificationPermission;
  endpoint: string | null;
  key: string | null;
  saved: string | null;
}

export type PushState = { kind: "hidden" | "unavailable" | "loading" | "failed" | "install" | "blocked" | "off" } | { kind: "on"; lastError?: string };

export const keys = {
  status: (): QueryKey => ["push", "status"],
  device: (): QueryKey => ["push", "device"],
};

const base64url = (b: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromBase64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const otherKey = (key: string | null, publicKey: string): boolean => key !== null && key !== publicKey;

export function pushState(i: {
  browser: Pick<PushBrowser, "desktop" | "ios" | "installed" | "supported">;
  hub: PushStatus | "none" | "unavailable" | "loading" | "failed";
  device: PushDevice | "loading" | "failed";
}): PushState {
  const { browser, hub, device } = i;
  const needsInstall = browser.ios && !browser.installed;
  if (browser.desktop || hub === "none" || (!needsInstall && !browser.supported)) return { kind: "hidden" };
  if (hub === "unavailable") return { kind: "unavailable" };
  if (hub === "loading") return { kind: "loading" };
  if (hub === "failed") return { kind: "failed" };
  if (needsInstall) return { kind: "install" };
  if (device === "loading") return { kind: "loading" };
  if (device === "failed") return { kind: "failed" };
  if (device.permission === "denied") return { kind: "blocked" };
  const on =
    device.permission === "granted" && hub.subscribed && device.endpoint !== null && device.endpoint === device.saved && !otherKey(device.key, hub.publicKey);
  return on ? { kind: "on", ...(hub.lastError ? { lastError: hub.lastError } : {}) } : { kind: "off" };
}

export async function readDevice(browser: PushBrowser): Promise<PushDevice> {
  const sub = await browser.subscription();
  const key = sub?.options.applicationServerKey;
  return { permission: browser.permission(), endpoint: sub?.endpoint ?? null, key: key ? base64url(key) : null, saved: browser.saved.get() };
}

async function send(api: Api, browser: PushBrowser, sub: PushSubscriptionLike): Promise<void> {
  const k = sub.toJSON().keys ?? {};
  await api.push.subscribe({ body: { endpoint: sub.endpoint, keys: { p256dh: k["p256dh"] ?? "", auth: k["auth"] ?? "" } } });
  browser.saved.set(sub.endpoint);
  browser.resent.set(null);
}

// Tabs take turns and read the status again: on the same old answer, the second would drop the subscription the first just renewed.
export async function resync(api: Api, browser: PushBrowser, status: PushStatus): Promise<void> {
  if (!browser.locks) return renew(api, browser, status);
  await browser.locks.request("wolfpack-push-resync", {}, async () => renew(api, browser, await api.push.status()));
}

// Also re-sends a changed endpoint: after pushsubscriptionchange the hub says "subscribed" but holds the old address.
async function renew(api: Api, browser: PushBrowser, status: PushStatus): Promise<void> {
  const sub = await browser.subscription();
  if (!sub) return;
  const device = await readDevice(browser);
  if (otherKey(device.key, status.publicKey)) {
    browser.saved.set(null);
    await sub.unsubscribe();
    return;
  }
  if (device.permission !== "granted" || device.saved === null) return;
  if (device.saved !== device.endpoint) return send(api, browser, sub);
  if (status.subscribed) return;
  if (browser.resent.get() !== sub.endpoint) {
    await send(api, browser, sub);
    browser.resent.set(sub.endpoint);
    return;
  }
  // Sent again and dropped again: the push service no longer takes this address.
  await sub.unsubscribe();
  await send(api, browser, await browser.subscribe(fromBase64url(status.publicKey)));
}

export const queries = {
  status: (api: Api): QueryDef<PushStatus> => ({ queryKey: keys.status(), queryFn: () => api.push.status(), staleTime: 0 }),
  device: (browser: PushBrowser): QueryDef<PushDevice> => ({ queryKey: keys.device(), queryFn: () => readDevice(browser), staleTime: 0 }),
};

const reread = () => [keys.status(), keys.device()];

export const mutations = {
  // `permission` is asked inside the tap: iOS refuses a request made after anything was awaited.
  turnOn: (api: Api, browser: PushBrowser): MutationDef<{ permission: Promise<NotificationPermission>; publicKey: string }, void> => ({
    mutationFn: async ({ permission, publicKey }) => {
      if ((await permission) !== "granted") return;
      let sub = await browser.subscription();
      const key = sub?.options.applicationServerKey;
      if (sub && key && base64url(key) !== publicKey) {
        await sub.unsubscribe();
        sub = null;
      }
      await send(api, browser, sub ?? (await browser.subscribe(fromBase64url(publicKey))));
    },
    invalidate: reread,
    invalidateOnError: reread,
  }),
  turnOff: (api: Api, browser: PushBrowser): MutationDef<void, void> => ({
    mutationFn: async () => {
      await api.push.unsubscribe();
      browser.saved.set(null);
      await browser
        .subscription()
        .then((s) => s?.unsubscribe())
        .catch(() => {});
    },
    invalidate: reread,
    invalidateOnError: reread,
  }),
};

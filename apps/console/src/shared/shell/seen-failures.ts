import { useMemo, useSyncExternalStore } from "react";

const KEY = "wolfpack:sidebar-seen-failures";
const CAP = 200;
const listeners = new Set<() => void>();

const raw = (): string => {
  try {
    return window.localStorage.getItem(KEY) ?? "[]";
  } catch {
    return "[]";
  }
};
const parse = (text: string): string[] => {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

export const failureKey = (t: { id: string; finishedAt?: string | undefined }): string => `${t.id}@${t.finishedAt ?? ""}`;

export function markFailureSeen(t: { id: string; state?: string | undefined; finishedAt?: string | undefined }): void {
  if (t.state !== "failed") return;
  const key = failureKey(t);
  if (parse(raw()).includes(key)) return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...parse(raw()), key].slice(-CAP)));
  } catch {
    return;
  }
  for (const fn of [...listeners]) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function useSeenFailures(): ReadonlySet<string> {
  const text = useSyncExternalStore(subscribe, raw, raw);
  return useMemo(() => new Set(parse(text)), [text]);
}

"use client";
// The one rule: once any answer says the locked helper is or was there for a wolf or a connection, no typed KEY goes to the wolf without
// an explicit choice, and for a connection the helper held, never. Sign-ins of new connections aren't covered.
import { useEffect, useState } from "react";
import { helperFingerprint, keyFingerprint } from "@wolfpack/client/browser";
import type { Connection, ListConnectionsResponse, WolfConnectionKey } from "@wolfpack/protocol";
import type { ConnectionsApi } from "../../shared/query/connections-service";
import { recall, remember } from "./model/connections";
import { helperGone } from "./model/helper";

const scoped = (kind: string, demo: string | null, wolf: string) => `wolfpack:${kind}:${demo ? `demo:${demo}:` : ""}${wolf}`;
const heldName = (demo: string | null, wolf: string, id: string) => `${scoped("held-by-helper", demo, wolf)}:${id}`;

/** Kept for good. The first answer says which Linux user holds it, or that none is known. */
export function markHeld(demo: string | null, wolf: string, id: string, user: string): void {
  remember(scoped("helper-seen", demo, wolf), "1");
  const name = heldName(demo, wolf, id);
  if (recall(name) === undefined) remember(name, user);
}
export const wasHeld = (demo: string | null, wolf: string, id: string): boolean => recall(heldName(demo, wolf, id)) !== undefined;
export const heldUser = (demo: string | null, wolf: string, id: string): string | undefined => recall(heldName(demo, wolf, id)) || undefined;

interface Answer {
  helper?: ListConnectionsResponse["helper"];
  connection?: Connection;
  connections?: Connection[];
}
export const helperKnown = (demo: string | null, wolf: string): boolean =>
  recall(scoped("helper-key", demo, wolf)) !== undefined || recall(scoped("helper-seen", demo, wolf)) !== undefined;

function note(demo: string | null, wolf: string, answer: Answer): void {
  if (answer.helper) remember(scoped("helper-seen", demo, wolf), "1");
  for (const c of answer.connections ?? (answer.connection ? [answer.connection] : []))
    if (c.runsOn === "helper") for (const id of [c.id, c.movedFrom]) if (id) markHeld(demo, wolf, id, helperGone(c) ? "" : (answer.helper?.user ?? ""));
}

/** Every answer is read here, so no screen has to remember to. */
export function rememberingHelper(api: ConnectionsApi, demo: string | null): ConnectionsApi {
  const noted =
    <A extends { path: { name: string } }, O, R extends object>(call: (args: A, options?: O) => Promise<R>) =>
    async (args: A, options?: O): Promise<R> => {
      const answer = await call(args, options);
      note(demo, args.path.name, answer as Answer);
      return answer;
    };
  return {
    list: noted(api.list),
    get: noted(api.get),
    create: noted(api.create),
    replaceKey: noted(api.replaceKey),
    disconnect: noted(api.disconnect),
    setRules: noted(api.setRules),
    startSignIn: noted(api.startSignIn),
    finishSignIn: noted(api.finishSignIn),
    signOut: noted(api.signOut),
  };
}

export type KeyTrust =
  | { state: "none" }
  | { state: "checking" }
  | { state: "ok"; publicKey: string; fingerprint: string }
  | { state: "changed"; fingerprint: string; accept: () => void };

export function useKeyTrust(wolf: string, key: WolfConnectionKey | undefined, demo: string | null): KeyTrust {
  const name = `wolfpack:connection-key:${demo ? `demo:${demo}:` : ""}${wolf}`;
  const [seen, setSeen] = useState<{ publicKey: string; fingerprint: string } | null>(null);
  const [, setAccepted] = useState(0);
  const publicKey = key?.publicKey;
  useEffect(() => {
    if (!publicKey) return;
    let live = true;
    void keyFingerprint(publicKey).then((fingerprint) => {
      if (!live) return;
      if (recall(name) === undefined) remember(name, fingerprint);
      setSeen({ publicKey, fingerprint });
    });
    return () => {
      live = false;
    };
  }, [publicKey, name]);
  if (!publicKey) return { state: "none" };
  if (seen?.publicKey !== publicKey) return { state: "checking" };
  if (recall(name) === seen.fingerprint) return { state: "ok", ...seen };
  return {
    state: "changed",
    fingerprint: seen.fingerprint,
    accept: () => {
      remember(name, seen.fingerprint);
      setAccepted((n) => n + 1);
    },
  };
}

export type HelperTrust =
  | { state: "none" }
  | { state: "checking" }
  | { state: "new"; fingerprint: string; user: string; pin: () => void }
  | { state: "ok"; publicKey: string; fingerprint: string; keyFingerprint: string; user: string; hostId: string }
  | { state: "changed"; fingerprint: string; user: string; before: { fingerprint: string; user: string }; accept: () => void };

const readPin = (name: string): { fingerprint: string; user: string } | undefined => {
  const [fingerprint, user] = recall(name)?.split(" ") ?? [];
  return fingerprint && /^([0-9a-f]{4}-){7}[0-9a-f]{4}$/.test(fingerprint) && user ? { fingerprint, user } : undefined;
};

/** The helper's key and Linux user, as the owner compared them. The fingerprint is computed here, the hub's is not taken. */
export function useHelperTrust(wolf: string, helper: ListConnectionsResponse["helper"], demo: string | null): HelperTrust {
  const name = scoped("helper-key", demo, wolf);
  const [seen, setSeen] = useState<{ publicKey: string; fingerprint: string; keyFingerprint: string } | null>(null);
  const [, setAccepted] = useState(0);
  const publicKey = helper?.publicKey;
  const user = helper?.user;
  useEffect(() => {
    if (!publicKey || !user) return;
    let live = true;
    void Promise.all([helperFingerprint(publicKey), keyFingerprint(publicKey)]).then(([fingerprint, short]) => {
      if (live) setSeen({ publicKey, fingerprint, keyFingerprint: short });
    });
    return () => {
      live = false;
    };
  }, [publicKey, user, name]);
  const pinned = readPin(name);
  if (!helper) return { state: "none" };
  if (seen?.publicKey !== helper.publicKey) return { state: "checking" };
  const now = { fingerprint: seen.fingerprint, user: helper.user };
  const pin = () => {
    remember(name, `${now.fingerprint} ${now.user}`);
    setAccepted((n) => n + 1);
  };
  if (!pinned) return { state: "new", ...now, pin };
  if (pinned.fingerprint === now.fingerprint && pinned.user === now.user)
    return { state: "ok", publicKey: helper.publicKey, hostId: helper.hostId, keyFingerprint: seen.keyFingerprint, ...now };
  return { state: "changed", ...now, before: pinned, accept: pin };
}

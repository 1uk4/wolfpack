"use client";
// What a wolf message row is doing. Outside the components: the lists remount and the buttons must stay disabled.
import { useSyncExternalStore } from "react";
import { answerRefusal } from "./refusal";

/** How long "Sent" / "Declined" stays before the chat's row goes. */
const SETTLED_MS = 1500;

export interface MessagePress {
  busy?: "send" | "decline";
  outcome?: string;
  error?: string;
  gone?: boolean;
}

let states: ReadonlyMap<string, MessagePress> = new Map();
const subs = new Set<() => void>();
const set = (id: string, s: MessagePress): void => {
  states = new Map(states).set(id, s);
  for (const cb of subs) cb();
};
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
const snapshot = () => states;

export const useMessagePresses = (): ReadonlyMap<string, MessagePress> => useSyncExternalStore(subscribe, snapshot, snapshot);

/** The hub's answer is the message as it now is: an earlier decision elsewhere comes back as that decision, which settles the row too. */
export async function decideMessage(id: string, action: "send" | "decline", call: () => Promise<{ message: { status: string } }>): Promise<void> {
  if (states.get(id)?.busy) return;
  set(id, { busy: action });
  try {
    const { message } = await call();
    const outcome = message.status === "declined" ? "Declined" : "Sent";
    set(id, { outcome });
    setTimeout(() => set(id, { outcome, gone: true }), SETTLED_MS);
  } catch (e) {
    set(id, { error: answerRefusal(e, `Could not ${action} the message. Try again.`) });
  }
}

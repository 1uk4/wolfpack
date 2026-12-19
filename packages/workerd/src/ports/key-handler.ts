/** Refusal codes a KeyHandler may return; they pass through to the hub unchanged. */
type KeyFailCode = "rejected_key" | "bad_seal" | "replay" | "store_failed" | "check_unreachable";
export type KeyResult = { ok: true; data?: unknown } | { ok: false; code: KeyFailCode; message?: string };

/**
 * Stores and removes keys on this machine. The command channel only forwards to it and never sees, keeps or logs a key: `sealed` is
 * opaque to the channel. Until one is passed to createCommandRunner, key.set / key.remove are not advertised and the hub answers
 * not_sent_unsupported.
 *
 * Where a key is stored must be an explicit input to the handler (a path or store it is constructed with), never derived from a home
 * directory: workerd-wolves cannot write a wolf's home .env (ProtectHome=yes, a different user, mode 600).
 */
export interface KeyHandler {
  set(a: { slot: string; sealed: string; hostId: string; cmdId: string }): Promise<KeyResult>;
  remove(a: { slot: string }): Promise<KeyResult>;
}

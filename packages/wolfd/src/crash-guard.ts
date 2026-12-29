/**
 * A rejection after startup keeps the process up, so a detached promise chain in a dependency can't crash-loop a
 * serving wolf. During startup it exits 1 for a restart, and an uncaught exception always does (state may be corrupt).
 */
export interface CrashGuard {
  /** Call once wolfd has resolved. */
  markStarted(): void;
}

let postStartRejections = 0;
/** Unhandled rejections seen after startup completed (process-wide; the guard keeps the process up). */
export const postStartRejectionCount = (): number => postStartRejections;
/** Test helper. */
export const resetPostStartRejectionCount = (): void => {
  postStartRejections = 0;
};

/** What to log for a thrown value: never its other fields, which can hold a request's headers or a key. */
function describe(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.stack ?? thrown.message;
  if (typeof thrown !== "object" || thrown === null) return String(thrown);
  const { name, message } = thrown as { name?: unknown; message?: unknown };
  const text = [name, message].filter((v) => typeof v === "string").join(": ");
  return text || "an object without a message";
}

export function installCrashGuard(proc: Pick<NodeJS.Process, "on">, opts: { exit?: (code: number) => void; log?: (...a: unknown[]) => void } = {}): CrashGuard {
  const exit = opts.exit ?? ((c) => process.exit(c));
  const log = opts.log ?? ((...a) => console.error(...a));
  let started = false;
  proc.on("uncaughtException", (err) => {
    log("[wolfd] Uncaught exception:", describe(err));
    exit(1);
  });
  proc.on("unhandledRejection", (reason) => {
    const detail = describe(reason);
    if (started) {
      postStartRejections++;
      log(`[wolfd] Unhandled rejection #${postStartRejections} after start (staying up):`, detail);
      return;
    }
    log("[wolfd] Unhandled rejection during startup:", detail);
    exit(1);
  });
  return {
    markStarted: () => {
      started = true;
    },
  };
}

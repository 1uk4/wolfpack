import { types } from "node:util";

const { isNativeError } = types;

// After startup a rejection keeps the daemon up, so a dependency's detached promise can't crash-loop it. A sync throw in a timer or handler is an uncaught exception: it exits.
export interface CrashGuard {
  markStarted(): void;
}

let postStartRejections = 0;
export const postStartRejectionCount = (): number => postStartRejections;
export const resetPostStartRejectionCount = (): void => {
  postStartRejections = 0;
};

const MAX_CAUSES = 3;

// Never log a field's value: it can hold a request's headers or a key.
function describe(thrown: unknown): string {
  try {
    if (isNativeError(thrown) || thrown instanceof Error) return describeError(thrown, MAX_CAUSES);
    if (typeof thrown === "function") return "a function";
    if (typeof thrown !== "object" || thrown === null) return String(thrown);
    const type = Object.getPrototypeOf(thrown)?.constructor?.name;
    return `${typeof type === "string" ? type : "object"} with fields: ${Object.keys(thrown).slice(0, 10).join(", ") || "none"}`;
  } catch {
    return "a value that can't be read";
  }
}

function describeError(err: Error, causesLeft: number): string {
  const { stack, message, code, cause, errors } = err as Error & { code?: unknown; errors?: unknown };
  const text = [stack, message].find((v) => typeof v === "string") ?? "an error without text";
  const systemCode = typeof code === "string" && /^(E[A-Z0-9]+|ERR_[A-Z0-9_]+)$/.test(code) ? ` [${code}]` : "";
  const nested = [cause, ...(Array.isArray(errors) ? errors : [])].filter((e) => isNativeError(e)).slice(0, MAX_CAUSES);
  return [text + systemCode, ...(causesLeft > 0 ? nested.map((e) => `caused by: ${describeError(e, causesLeft - 1)}`) : [])].join("\n");
}

export function installCrashGuard(
  proc: Pick<NodeJS.Process, "on">,
  daemon: "wolfd" | "workerd" | "hubd",
  opts: { exit?: (code: number) => void; log?: (...a: unknown[]) => void } = {},
): CrashGuard {
  const exit = opts.exit ?? ((c) => process.exit(c));
  const log = opts.log ?? ((...a) => console.error(...a));
  let started = false;
  proc.on("uncaughtException", (err) => {
    log(`[${daemon}] Uncaught exception:`, describe(err));
    exit(1);
  });
  proc.on("unhandledRejection", (reason) => {
    const detail = describe(reason);
    if (started) {
      postStartRejections++;
      log(`[${daemon}] Unhandled rejection #${postStartRejections} after start (staying up):`, detail);
      return;
    }
    log(`[${daemon}] Unhandled rejection during startup:`, detail);
    exit(1);
  });
  return {
    markStarted: () => {
      started = true;
    },
  };
}

/**
 * Optional hook from the coding tools into wolfd's change tracker (wolfd/changes). wolfd installs one per process; with none
 * installed the wrappers below are pass-throughs. A hook failure never blocks or fails a tool call.
 */
import { isAbsolute, resolve } from "node:path";
import { threadIdOfConversation } from "./fence.js";

export interface ChangeHook {
  /** Before `write`/`edit` touches absPath: snapshot the pre-image. `signal.aborted` turns true when the timeout lets the write go ahead: a late snapshot must then be dropped. */
  touch(threadId: string, absPath: string, signal?: { aborted: boolean }): Promise<void>;
  /** Around `bash`: `before` lets the set exist first; `after` rescans. */
  bash(threadId: string, phase: "before" | "after"): Promise<void>;
}

let hook: ChangeHook | undefined;
let timeoutMs = 1500;
export function setChangeHook(h: ChangeHook | undefined, opts?: { timeoutMs?: number }): void {
  hook = h;
  timeoutMs = opts?.timeoutMs ?? HOOK_TIMEOUT_MS;
}
/** Removes the hook only if it is still `h`, so closing one server never unhooks another. */
export function clearChangeHook(h: ChangeHook): void {
  if (hook === h) hook = undefined;
}

/** The tracker may never delay a tool call by more than this; after it the call goes ahead and the slow work finishes unobserved. */
export const HOOK_TIMEOUT_MS = 1500;
const bounded = (run: ((signal: { aborted: boolean }) => Promise<void>) | undefined): Promise<void> => {
  const signal = { aborted: false };
  let timer: NodeJS.Timeout;
  const slow = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      signal.aborted = true;
      console.warn(`[wolfd] change tracker hook exceeded ${timeoutMs} ms; continuing`);
      resolve();
    }, timeoutMs);
    timer.unref?.();
  });
  const p = run ? run(signal).catch(() => undefined) : Promise.resolve();
  return Promise.race([p, slow]).finally(() => clearTimeout(timer));
};

type Exec = (args: { path?: unknown }, api: { env?: { cwd?: string }; conversationId?: unknown }, context: unknown) => unknown;
interface Executable {
  execute?: unknown;
}
const quiet = (p: Promise<void> | undefined) => (p ?? Promise.resolve()).catch(() => undefined);

export function trackWriteTool<T extends Executable>(tool: T): T {
  const inner = tool.execute as Exec;
  return {
    ...tool,
    execute: (args: { path?: unknown }, api: { env?: { cwd?: string }; conversationId?: unknown }, context: unknown) => {
      const threadId = threadIdOfConversation(api?.conversationId);
      const cwd = api?.env?.cwd;
      if (!hook || !threadId || !cwd || typeof args?.path !== "string") return inner(args, api, context);
      const abs = isAbsolute(args.path) ? args.path : resolve(cwd, args.path);
      return bounded((sig) => hook!.touch(threadId, abs, sig)).then(() => inner(args, api, context));
    },
  } as unknown as T;
}

export function trackBashTool<T extends Executable>(tool: T): T {
  const inner = tool.execute as Exec;
  return {
    ...tool,
    execute: (args: { path?: unknown }, api: { env?: { cwd?: string }; conversationId?: unknown }, context: unknown) => {
      const threadId = threadIdOfConversation(api?.conversationId);
      if (!hook || !threadId) return inner(args, api, context);
      const h = hook;
      return bounded(() => h.bash(threadId, "before")).then(async () => {
        try {
          return await inner(args, api, context);
        } finally {
          void quiet(h.bash(threadId, "after"));
        }
      });
    },
  } as unknown as T;
}

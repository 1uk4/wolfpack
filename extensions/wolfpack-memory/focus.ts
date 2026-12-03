/**
 * The bound item as the tools see it: the SDK's thread focus first (GET/PUT/DELETE /v1/threads/:id/focus), the local binding until
 * F13 serves those routes (decision 0040). The SDK answers `unavailable` (owner F13) before any request; any failure of the
 * focus lookup falls back to the local binding, and the error never reaches the model.
 */
import { V1ClientError } from "@wolfpack/client";

export interface Focus { workspace: string | null; itemId: string | null }

export interface FocusSource {
  getFocus(threadId: string): Promise<Focus>;
  setFocus(threadId: string, focus: { workspace: string; itemId: string }): Promise<unknown>;
  clearFocus(threadId: string): Promise<unknown>;
}

/**
 * The focus routes are not there (F13: the SDK answers `unavailable`) or the hub cannot be reached (timeout, 502-504, a failed fetch):
 * the local binding stands. Any other failure (401/403, a malformed answer) is a real fault and is not hidden.
 */
function noFocusRoute(e: unknown): boolean {
  if (e instanceof V1ClientError) return e.code === "unavailable" || e.code === "timeout" || e.status === 502 || e.status === 503 || e.status === 504;
  const name = (e as { name?: unknown } | null)?.name;
  return e instanceof TypeError || name === "TypeError" || name === "AbortError" || name === "TimeoutError";
}

/** The thread's focus from the SDK, or `local()` when there is no thread or the lookup fails (F13 not built, hub unreachable). */
export async function resolveFocus<T>(
  src: FocusSource,
  threadId: string | undefined,
  local: () => Promise<T | null>,
  fromFocus: (workspace: string, itemId: string) => T,
): Promise<T | null> {
  if (!threadId) return local();
  try {
    const f = await src.getFocus(threadId);
    return f.itemId ? fromFocus(f.workspace ?? "", f.itemId) : local(); // no focus on the hub: the local binding may still hold one
  } catch (e) {
    if (noFocusRoute(e)) return local();
    throw e;
  }
}

/** Tell the SDK about a bind (`focus`) or an unbind (null). The local binding is still written by the caller, so a failure here is ignored. */
export async function mirrorFocus(src: FocusSource, threadId: string | undefined, focus: { workspace: string; itemId: string } | null): Promise<void> {
  if (!threadId) return;
  try {
    if (focus) await src.setFocus(threadId, focus);
    else await src.clearFocus(threadId);
  } catch { /* unavailable until F13: the local binding stands */ }
}

/**
 * The bound item as the tools see it: the SDK's thread focus first (GET/PUT/DELETE /v1/threads/:id/focus), the local binding until
 * F13 serves those routes (decision 0040). The SDK answers `unavailable` (owner F13) before any request; any failure of the
 * focus lookup falls back to the local binding, and the error never reaches the model.
 */
export interface Focus { workspace: string | null; itemId: string | null }

export interface FocusSource {
  getFocus(threadId: string): Promise<Focus>;
  setFocus(threadId: string, focus: { workspace: string; itemId: string }): Promise<unknown>;
  clearFocus(threadId: string): Promise<unknown>;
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
  } catch {
    return local();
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

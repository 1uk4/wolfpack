/**
 * The key of a thread in the live state, and the owner's `<wolf>/<slug>` target format.
 * wolfd thread ids are usually already wolf-prefixed (`howler/feature-x`); a roster row or URL slug is bare (`feature-x`).
 * Both give `howler/feature-x`. Idempotent. An id prefixed with ANOTHER wolf (`alpha/x` under `howler`) is treated as a slug: `howler/alpha/x`.
 */
export function threadKey(wolf: string, threadId: string): string {
  return threadId.startsWith(`${wolf}/`) ? threadId : `${wolf}/${threadId}`;
}

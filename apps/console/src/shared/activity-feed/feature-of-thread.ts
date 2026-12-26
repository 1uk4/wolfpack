/**
 * The feature (full work id) a thread stands for: its slug `feature-work-<domain>-<id>`; else a `feature-*` slug bound to a work item.
 * The home thread and other threads are not features, even when bound to a work item (they stay dots and link to the feature).
 */
export function featureOfThread(threadId: string, bound?: { kind: string; id: string }): string | undefined {
  const slug = threadId.slice(threadId.lastIndexOf("/") + 1);
  const m = /^feature-(work-[a-z0-9]+-[a-z0-9]+)$/i.exec(slug);
  if (m) return m[1];
  if (/^feature-/i.test(slug) && bound?.kind === "work-item") return bound.id;
  return undefined;
}

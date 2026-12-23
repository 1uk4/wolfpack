// One plain sentence for a failed load. Never shows route text, schema errors or JSON: an older daemon that lacks a route or answers in an old shape
// reads as "needs a newer wolf"; anything else as a short retry line. `what` is the noun phrase being loaded ("prompt texts", "the wolf's models").
type Failure = { status?: number; code?: string; message?: string } | string | null | undefined;

const text = (err: Failure): string => (typeof err === "string" ? err : (err?.message ?? ""));

/** True when the failure means the runtime has no such route, or answered in a shape this console does not know: an older wolfd. */
export function isOlderDaemon(err: Failure): boolean {
  if (!err || typeof err === "string") return /no (\/v1 )?route|not found/i.test(text(err));
  return (
    err.status === 404 ||
    err.status === 405 ||
    err.code === "not_found" ||
    /no (\/v1 )?route|not found|invalid_type|expected|zod|schema|unexpected token|json/i.test(text(err))
  );
}

export function friendlyLoadError(err: Failure, what: string): string {
  if (isOlderDaemon(err)) return `Needs a newer wolf to show ${what}. Update this machine from Pack.`;
  const code = typeof err === "object" && err ? err.code : undefined;
  if (code === "forbidden" || (typeof err === "object" && err?.status === 403) || (typeof err === "string" && /only the owner/i.test(err)))
    return `Only the owner can see ${what}.`;
  if (/network|failed to fetch|offline|timeout|timed out/i.test(text(err))) return `Can't reach this machine to load ${what}. Check the connection and retry.`;
  return `Couldn't load ${what}. Try again in a moment.`;
}

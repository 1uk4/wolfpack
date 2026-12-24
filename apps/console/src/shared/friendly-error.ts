// One plain sentence for a failed load. Never shows route text, schema errors or JSON: an older daemon that lacks a route or answers in an old shape
// reads as "needs a newer wolf"; anything else as a short retry line. `what` is the noun phrase being loaded ("prompt texts", "the wolf's models").
type Failure = { status?: number; code?: string; message?: string } | null | undefined;
// A bare string is not accepted: it would drop the error code, and a forbidden load would read as a generic failure.

const text = (err: Failure): string => err?.message ?? "";

/** True when the failure means the runtime has no such route, or answered in a shape this console does not know: an older wolfd. */
export function isOlderDaemon(err: Failure): boolean {
  if (!err) return false;
  return (
    err.status === 404 ||
    err.status === 405 ||
    err.code === "not_found" ||
    /no (\/v1 )?route|not found|invalid_type|expected|zod|schema|unexpected token|json/i.test(text(err))
  );
}

export function friendlyLoadError(err: Failure, what: string): string {
  if (isOlderDaemon(err)) return `Needs a newer wolf to show ${what}. Update this machine from Pack.`;
  if (err?.code === "forbidden" || err?.status === 403) return `Only the owner can see ${what}.`;
  if (/network|failed to fetch|offline|timeout|timed out/i.test(text(err))) return `Can't reach this machine to load ${what}. Check the connection and retry.`;
  return `Couldn't load ${what}. Try again in a moment.`;
}

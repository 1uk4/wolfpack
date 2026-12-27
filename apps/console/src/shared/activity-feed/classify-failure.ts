const statusOf = (e: unknown): number | undefined =>
  e && typeof e === "object" && typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : undefined;

/** How a failed activity read is shown: 401 signed out, 403/404 an empty state (no activity on this hub), anything else an error with retry. */
export function classifyFailure(e: unknown): "signed-out" | "empty" | "error" {
  const s = statusOf(e);
  if (s === 401) return "signed-out";
  if (s === 403 || s === 404) return "empty";
  return "error";
}

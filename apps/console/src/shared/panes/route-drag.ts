/** The drag payload a sidebar item carries: its hash route (work-wolfpack-FG9xqgp). Distinct from the wolf drag, so each drop target takes only its own. */
export const ROUTE_DRAG = "application/x-wolfpack-route";

/** The route a drag carries, or null when it is not a route drag or the value is not a hash route. */
export function draggedRoute(dt: Pick<DataTransfer, "getData">): string | null {
  const r = dt.getData(ROUTE_DRAG);
  // A hash route only: not protocol-relative ("//host") and no scheme ("javascript:", "http:").
  if (!r.startsWith("/") || r.startsWith("//") || /[a-z][a-z0-9+.-]*:/i.test(r)) return null;
  return r;
}

/** Is a drag carrying a route? (During dragover only the types are readable.) */
export const dragsRoute = (dt: { types?: ArrayLike<string> } | null | undefined): boolean => Array.from(dt?.types ?? []).includes(ROUTE_DRAG);

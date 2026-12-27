/**
 * Is movement allowed right now? The Motion setting decides (the applier mirrors it to `html[data-motion]`);
 * the OS reduced-motion flag counts only before the setting has loaded. Plain module: no React, safe on the server.
 */
export function motionEnabled(): boolean {
  const m = typeof document !== "undefined" ? document?.documentElement?.dataset?.motion : undefined;
  if (m === "on") return true;
  if (m === "off") return false;
  return !(typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

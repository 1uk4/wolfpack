import type { SystemManifest } from "../manifest";
import { resolveHash, type Resolved } from "../shell/hash-router";

/** Resolves a pane route ("/work?id=x") against the manifests. Same rules as the hash router; pages use query routes, so no `:param` patterns. */
export function resolvePaneRoute(route: string, systems: readonly SystemManifest[]): Resolved {
  return resolveHash(`#${route}`, systems);
}

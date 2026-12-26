import { redirectHash, type HashRedirect } from "./hash-redirects";
import type { RouteDef, SystemId, SystemManifest } from "../manifest";

/** The pairing page is not a system: it must work before any system does (F16 tasks 2 and 7 fill it in). */
export const PAIR_PATH = "/pair";

export interface HashAddress {
  /** "/work". Always starts with "/", never ends with one (except the root "/"). */
  path: string;
  query: URLSearchParams;
}

/** Splits a location hash ("#/work?id=a") into path and query. "", "#" and "#/" are the root. */
export function parseHash(hash: string): HashAddress {
  const raw = hash.replace(/^#/, "");
  const cut = raw.indexOf("?");
  const pathPart = cut < 0 ? raw : raw.slice(0, cut);
  const query = new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1));
  const trimmed = pathPart.replace(/\/+$/, "");
  const path = trimmed === "" ? "/" : trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return { path, query };
}

export type Resolved =
  | { kind: "home"; query: URLSearchParams }
  | { kind: "pair"; query: URLSearchParams }
  | { kind: "route"; system: SystemId; route: RouteDef; query: URLSearchParams }
  | { kind: "not-found"; path: string; query: URLSearchParams };

/** Finds the page for a hash address in the manifests' routes. A route resolves whether its system is switched on or off. Pure. */
export function resolveHash(hash: string, systems: readonly SystemManifest[], redirects?: readonly HashRedirect[]): Resolved {
  const { path, query } = parseHash(redirectHash(hash, redirects) ?? hash);
  if (path === "/") return { kind: "home", query };
  if (path === PAIR_PATH) return { kind: "pair", query };
  for (const s of systems) {
    const route = s.routes.find((r) => r.path === path);
    if (route) return { kind: "route", system: s.id, route, query };
  }
  return { kind: "not-found", path, query };
}

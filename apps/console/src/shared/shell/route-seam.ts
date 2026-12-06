import { useMemo, useSyncExternalStore } from "react";
import type { SystemManifest } from "../manifest";
import { linkFromFocused, useLayoutOptional, usePaneIndex } from "../panes/pane-context";
import { MULTI_PREFIX, parseLayout } from "../panes/url";
import { parseHash, resolveHash, type Resolved } from "./hash-router";
import { redirectHash } from "./hash-redirects";
import { oldLocationTarget } from "./old-paths";

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

/** The route of the focused pane in a location hash: "/work?id=x" for `#/work?id=x` and for a multi-pane hash alike. "/" for the root. */
function focusedRoute(hash: string): string {
	const l = parseLayout(hash);
	if (!l) return "/";
	return l.panes[l.full ?? l.focus]?.route ?? "/";
}

export function hashPath(hash: string): string {
	return parseHash(focusedRoute(hash)).path;
}

/**
 * The route the calling component lives in: its own pane's route inside a pane, else the focused pane's (the shell, the pair gate),
 * else the location hash (no provider mounted). The hooks below all read it, so existing views follow their pane unchanged.
 */
function useActiveRoute(): string {
	const hash = useSyncExternalStore(
		subscribe,
		() => window.location.hash,
		() => "",
	);
	const lay = useLayoutOptional();
	const index = usePaneIndex();
	if (!lay) return focusedRoute(hash);
	const p = lay.layout.panes[index ?? lay.layout.full ?? lay.layout.focus];
	return p?.route ?? "/";
}

export function useHashPath(): string {
	return parseHash(useActiveRoute()).path;
}

/** The query of the current route (`#/pack?section=keys` gives section=keys). Views read their query-route parameters here. */
export function useHashQuery(): URLSearchParams {
	const route = useActiveRoute();
	return useMemo(() => parseHash(route).query, [route]);
}

/** The current route resolved against the manifests. */
export function useRoute(systems: readonly SystemManifest[]): Resolved {
	return resolveHash(useActiveRoute(), systems);
}

/** Moves to a hash address (`hashRoute(...)`). The one place views change the route, so tests can watch it. With the pane host mounted it is a link clicked in the focused pane (see linkMode); without it, it sets the hash. */
export function goTo(hash: string): void {
	const route = hash.replace(/^#/, "");
	if (route.startsWith("/") && !route.startsWith(MULTI_PREFIX) && linkFromFocused(route)) return;
	window.location.hash = hash;
}

/** On load: an old console path or query ("/work/a", "/?pack=keys") is rewritten in place to its hash address. Returns whether it moved. */
export function applyOldLocation(): boolean {
	const { pathname, search, hash } = window.location;
	let target = oldLocationTarget(pathname, search, hash);
	// A single-route hash that the nav regroup moved ("#/graph" to "#/kb") is rewritten too; multi-pane hashes are redirected pane by pane in parseLayout.
	const at = (target ?? `${pathname}${search}${hash}`).indexOf("#");
	if (at >= 0) {
		const full = target ?? `${pathname}${search}${hash}`;
		const moved = redirectHash(full.slice(at));
		if (moved !== null) target = `${full.slice(0, at)}${moved}`;
	}
	if (target === null) return false;
	window.history.replaceState(null, "", target);
	window.dispatchEvent(new HashChangeEvent("hashchange"));
	return true;
}

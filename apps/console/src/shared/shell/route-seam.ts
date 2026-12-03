import { useMemo, useSyncExternalStore } from "react";
import type { SystemManifest } from "../manifest";
import { parseHash, resolveHash, type Resolved } from "./hash-router";
import { oldLocationTarget } from "./old-paths";

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

export function hashPath(hash: string): string {
	return parseHash(hash).path;
}

export function useHashPath(): string {
	return useSyncExternalStore(
		subscribe,
		() => hashPath(window.location.hash),
		() => "/",
	);
}

/** The query of the current hash (`#/pack?section=keys` gives section=keys). Views read their query-route parameters here. */
export function useHashQuery(): URLSearchParams {
	const hash = useSyncExternalStore(
		subscribe,
		() => window.location.hash,
		() => "",
	);
	return useMemo(() => parseHash(hash).query, [hash]);
}

/** The current hash resolved against the manifests. The shell re-renders on every hashchange. */
export function useRoute(systems: readonly SystemManifest[]): Resolved {
	const hash = useSyncExternalStore(
		subscribe,
		() => window.location.hash,
		() => "",
	);
	return resolveHash(hash, systems);
}

/** Moves to a hash address (`hashRoute(...)`). The one place views change the route, so tests can watch it. */
export function goTo(hash: string): void {
	window.location.hash = hash;
}

/** On load: an old console path or query ("/work/a", "/?pack=keys") is rewritten in place to its hash address. Returns whether it moved. */
export function applyOldLocation(): boolean {
	const { pathname, search, hash } = window.location;
	const target = oldLocationTarget(pathname, search, hash);
	if (target === null) return false;
	window.history.replaceState(null, "", target);
	window.dispatchEvent(new HashChangeEvent("hashchange"));
	return true;
}

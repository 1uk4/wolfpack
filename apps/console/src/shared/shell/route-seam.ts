import { useSyncExternalStore } from "react";

// SEAM: F16 task 5 replaces this with the hash router (old-path redirects, query routes, not-found).
// Until then the shell only needs the path part of the current hash, e.g. "#/work?id=a" gives "/work".
function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

export function hashPath(hash: string): string {
	const path = hash.replace(/^#/, "").split("?")[0] ?? "";
	return path === "" ? "/" : path;
}

export function useHashPath(): string {
	return useSyncExternalStore(
		subscribe,
		() => hashPath(window.location.hash),
		() => "/",
	);
}

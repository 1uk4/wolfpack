// Single-Mac mode on the client: the desktop preload exposes `window.wolfpack.singleMac === true` when the app runs its own runtime. The server-side gate is the real
// one; this only hides what cannot work there. Dev: `?singleMac=1` forces it for the tab's session, `?singleMac=0` clears it.
export function readSingleMac(): boolean {
	if (typeof window === "undefined") return false;
	if (process.env.NODE_ENV === "development") {
		const q = new URLSearchParams(window.location.search).get("singleMac");
		if (q === "1") window.sessionStorage.setItem("wolfpack.dev.singleMac", "1");
		else if (q === "0") window.sessionStorage.removeItem("wolfpack.dev.singleMac");
		if (window.sessionStorage.getItem("wolfpack.dev.singleMac") === "1") return true;
	}
	return (window as unknown as { wolfpack?: { singleMac?: boolean } }).wolfpack?.singleMac === true;
}

// Whether the desktop sidebar is open, kept per browser (the old sidebar's `wolfpack:sidebar-open` key). Open until the owner collapses it.
export const SIDEBAR_KEY = "wolfpack:sidebar-open";

type Store = Pick<Storage, "getItem" | "setItem">;

export function readSidebarOpen(store: Store): boolean {
	try {
		return store.getItem(SIDEBAR_KEY) !== "0";
	} catch {
		return true;
	}
}

export function writeSidebarOpen(store: Store, open: boolean): void {
	try {
		store.setItem(SIDEBAR_KEY, open ? "1" : "0");
	} catch {
		/* private mode: the choice lasts this page only */
	}
}

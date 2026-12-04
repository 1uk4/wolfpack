// The font list for the Reading font menu. The local-font API needs a user gesture, so it is read inside the click, once per page life.
export const CURATED_FONTS = ["Arial", "CMU Serif", "Courier New", "Georgia", "Helvetica", "Helvetica Neue", "Menlo", "Times New Roman", "Trebuchet MS", "Verdana"] as const;

export interface FontList { families: string[]; /** "installed": a real list. "curated": the fallback list, and why. */ source: "installed" | "no-api" | "unreadable" }

type Queryable = { queryLocalFonts?: () => Promise<{ family: string }[]> };
let cached: FontList | null = null;

/** Sorted unique families without the default; the curated list when the API is missing, fails or comes back empty. */
export async function listFonts(win: Queryable, defaultFamily: string): Promise<FontList> {
	if (cached) return cached;
	const curated = (source: "no-api" | "unreadable"): FontList => ({ families: [...CURATED_FONTS], source });
	if (typeof win.queryLocalFonts !== "function") return curated("no-api");
	let list: FontList;
	try {
		const faces = await win.queryLocalFonts();
		const families = [...new Set(faces.map((f) => f.family))].filter((f) => f !== defaultFamily).sort((a, b) => a.localeCompare(b));
		list = families.length > 0 ? { families, source: "installed" } : curated("unreadable");
	} catch {
		list = curated("unreadable");
	}
	if (list.source === "installed") cached = list;
	return list;
}

export function fontFooter(source: FontList["source"]): string {
	if (source === "installed") return "Your installed fonts";
	return source === "no-api" ? "Common families — your installed list needs the desktop app" : "Common families — installed fonts could not be read";
}

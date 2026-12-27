// The font choices for the reading font: the fonts installed on this device when the browser can list them, else a short curated list.

export type FontSource = "installed" | "no-api" | "unreadable";
export interface FontList {
  families: string[];
  source: FontSource;
}

export const DEFAULT_FAMILY = "Source Sans 3";

const CURATED = ["Arial", "CMU Serif", "Courier New", "Georgia", "Helvetica", "Helvetica Neue", "Menlo", "Times New Roman", "Trebuchet MS", "Verdana"];

export interface FontWindowLike {
  queryLocalFonts?: () => Promise<ReadonlyArray<{ family: string }>>;
}

let cached: Promise<FontList> | null = null;

async function read(win: FontWindowLike): Promise<FontList> {
  if (typeof win.queryLocalFonts !== "function") return { families: [...CURATED], source: "no-api" };
  try {
    const found = await win.queryLocalFonts();
    const names = [...new Set(found.map((f) => f.family))].filter((n) => n && n !== DEFAULT_FAMILY).sort((a, b) => a.localeCompare(b));
    return names.length > 0 ? { families: names, source: "installed" } : { families: [...CURATED], source: "unreadable" };
  } catch {
    return { families: [...CURATED], source: "unreadable" };
  }
}

/** Read once per page load; later calls get the same answer. */
export function listFonts(win: FontWindowLike): Promise<FontList> {
  cached ??= read(win);
  return cached;
}

const FOOTERS: Record<FontSource, string> = {
  installed: "Your installed fonts",
  "no-api": "Common families — your installed list needs the desktop app",
  unreadable: "Common families — installed fonts could not be read",
};

export function fontFooter(source: FontSource): string {
  return FOOTERS[source];
}

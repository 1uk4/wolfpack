// Draws Mermaid source to an SVG string in the console's own theme. The library is large, so it loads on the first draw only,
// and importing this module does nothing.

/** Chart text matches the prose size; callers cap a chart's width by dividing by this. */
export const MERMAID_FONT_SIZE = 16;

const UI_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

interface MermaidLib {
  initialize(config: Record<string, unknown>): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}
type Loader = () => Promise<MermaidLib>;

const defaultLoader: Loader = async () => {
  const mod = (await import("mermaid")) as unknown as { default?: MermaidLib } & MermaidLib;
  return mod.default ?? mod;
};

let loader: Loader = defaultLoader;
let loaded: Promise<MermaidLib> | null = null;

/** Swap how the library is imported (the in-memory stand-in of a test); drops the cached import. */
export function setMermaidLoader(next?: Loader): void {
  loader = next ?? defaultLoader;
  loaded = null;
}

function library(): Promise<MermaidLib> {
  if (!loaded) {
    loaded = loader().catch((err: unknown) => {
      loaded = null;
      throw err;
    });
  }
  return loaded;
}

/** The theme variable on the document root, or the fallback when it is empty or unreadable. */
function themeVar(name: string, fallback: string): string {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}

function themeVariables(): Record<string, string> {
  const background = themeVar("--background", "#ffffff");
  const foreground = themeVar("--foreground", "#111111");
  const border = themeVar("--border", "#cccccc");
  const primary = themeVar("--primary", "#0f766e");
  const card = themeVar("--card", background);
  return {
    background,
    primaryColor: card,
    primaryBorderColor: border,
    lineColor: border,
    primaryTextColor: foreground,
    textColor: foreground,
    edgeLabelBackground: background,
    tertiaryColor: primary,
    fontFamily: UI_FONT,
    fontSize: `${MERMAID_FONT_SIZE}px`,
  };
}

/** A fresh element id per call: Mermaid caches by id, and the inline view and the overlay must not share one. */
const freshId = (): string => `mmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Resolves to the SVG; rejects with an Error carrying Mermaid's message when the source does not parse or draw. */
export async function renderMermaid(source: string): Promise<string> {
  const lib = await library();
  lib.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    fontFamily: UI_FONT,
    fontSize: MERMAID_FONT_SIZE,
    themeVariables: themeVariables(),
  });
  try {
    return (await lib.render(freshId(), source)).svg;
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err));
  }
}

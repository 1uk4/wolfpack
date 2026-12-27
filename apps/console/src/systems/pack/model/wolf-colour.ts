// The wolf colour picker: the theme palette (THREAD_COLORS, the same table wolfHex reads) and the patch a pick saves.
import { THREAD_COLORS, THREAD_COLOR_KEYS } from "@wolfpack/protocol";

export const colourSwatches = (): { key: string; hex: string }[] => THREAD_COLOR_KEYS.map((key) => ({ key, hex: THREAD_COLORS[key] }));

/** The PATCH /v1/wolves/:name body for a pick: the persona with its colour replaced. */
export const colourPatch = (persona: Record<string, unknown>, key: string): { persona: Record<string, unknown> } => ({ persona: { ...persona, color: key } });

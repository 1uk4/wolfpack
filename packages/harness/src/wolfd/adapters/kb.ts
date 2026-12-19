/** The kb-curate-backed KbPort. Same module-level seam as `adapters/hub.ts`. */
import { hubKbFromEnv, startHubKb } from "@wolfpack/kb-curate/hub-kb";
import type { KbPort } from "../ports/kb.js";

export const kbAdapter: KbPort = { hubKbFromEnv, startHubKb };

let bound: KbPort | undefined;
export function kb(): KbPort { return bound ?? kbAdapter; }
export function bindKb(port: KbPort): void { bound = port; }
export function resetKb(): void { bound = undefined; }

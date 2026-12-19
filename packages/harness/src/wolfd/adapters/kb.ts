/** The kb-curate-backed KbPort. Same module-level seam as `adapters/hub.ts`. */
import { hubKbFromEnv, startHubKb } from "@wolfpack/kb-curate/hub-kb";
import * as core from "@wolfpack/kb-core";
import * as store from "@wolfpack/kb-store/shared";
import * as librarian from "@wolfpack/kb-curate/librarian";
import * as read from "@wolfpack/kb-read";
import * as graph from "@wolfpack/kb-read/graph";
import type { KbPort } from "../ports/kb.js";

export const kbAdapter: KbPort = { ...core, ...store, ...librarian, ...read, ...graph, hubKbFromEnv, startHubKb };

export function kb(): KbPort { return kbAdapter; }

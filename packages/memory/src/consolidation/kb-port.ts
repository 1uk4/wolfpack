/**
 * The `KbPort` the wolf runtime hands to `@wolfpack/memory` (decision 0080): the KB package's port over this wolf's roots,
 * searching the hub first (POST /v1/kb/search, from the wolf's hub env) and the mirror's lexical search when the hub is
 * unreachable or not configured.
 */
import { createKbPort } from "@wolfpack/kb-read/client";
import type { KbRoots } from "@wolfpack/kb-core";
import { hubTargetFromEnv } from "@wolfpack/client/glue";
import type { KbPort } from "../kb-port/kb-port.js";

export function kbPortFor(roots: KbRoots, env: NodeJS.ProcessEnv = process.env): KbPort {
  return createKbPort({ roots, hub: hubTargetFromEnv(env) });
}

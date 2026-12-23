import type { SystemId, SystemManifest } from "../manifest";

/** Topics the shell itself needs (the needs-you bell): allowed whichever systems are switched off. */
export const SHELL_TOPICS: readonly string[] = ["needs-you"];

/**
 * The topics to subscribe on this device (13-console.md §2): the topics of every enabled system, plus every topic an enabled system
 * consumes (Graph reads pack.activity) even when the system that owns it is off. A required system is always enabled.
 * Pure: the shell passes the manifests and the device's hidden-systems set.
 */
export function enabledTopics(manifests: readonly Pick<SystemManifest, "id" | "required" | "topics" | "consumes">[], hidden: Iterable<SystemId>): Set<string> {
  const off = new Set(hidden);
  const out = new Set<string>();
  for (const m of manifests) {
    if (!m.required && off.has(m.id)) continue;
    for (const t of m.topics) out.add(t);
    for (const c of m.consumes) out.add(c.topic);
  }
  return out;
}

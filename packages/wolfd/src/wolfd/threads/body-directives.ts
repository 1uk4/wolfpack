/**
 * Directives in a work item's working document: a line `<key>: <value>` outside any code fence. The feature's own
 * document wins; its parent initiative's is the fallback.
 */

/** Key of the base-branch directive (`branch-base: <ref>`). */
export const BRANCH_BASE_KEY = "branch-base";

/** Key of the autoship directive (`autoship: tasks`): task_done from the feature's own thread ships without the owner card. */
export const AUTOSHIP_KEY = "autoship";

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The value of the first `<key>: <value>` line outside fenced code (key case-insensitive); undefined when absent or empty. */
export function readDirective(body: string | undefined, key: string): string | undefined {
  if (!body) return undefined;
  const re = new RegExp(`^\\s*${escapeRe(key)}:\\s*(\\S.*?)\\s*$`, "i");
  let fence: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = undefined;
      continue;
    }
    if (fence) continue;
    const m = re.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

/** The directive from the feature's body, else from its parent's. */
export function resolveDirective(featureBody: string | undefined, parentBody: string | undefined, key: string): string | undefined {
  return readDirective(featureBody, key) ?? readDirective(parentBody, key);
}

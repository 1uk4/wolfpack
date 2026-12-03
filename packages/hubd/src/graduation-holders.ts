/**
 * Which machines hold a graduating item's den topics (F9d, decision 0086).
 *
 * Assignee only: the machine of the wolf the item is assigned to. An owner-assigned or unassigned item has none. Other machines whose
 * den holds topics sourced from the item are not found (a follow-up: wolves would announce the source items they hold). The busy check
 * and the deferred promote both ask this one function, so the rule lives in one place.
 */
export interface GraduationHolder {
  wolf: string;
  /** The host id the hub sends commands to. */
  host: string;
}

export function graduationHolders(assignee: string | undefined, ownerAssignee: string, wolves: { name: string; host?: string }[]): GraduationHolder[] {
  if (!assignee || assignee === ownerAssignee) return [];
  const host = wolves.find((w) => w.name === assignee)?.host;
  return host ? [{ wolf: assignee, host }] : [];
}

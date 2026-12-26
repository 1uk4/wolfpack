// The scope of the docked panel: which wolf (and which feature thread) its Activity, Memory and Knowledge views show. `{}` is All wolves.
// On the Knowledge page it follows the graph selection (graph/model/panel-selection.ts). Pure helpers.
/** The Knowledge page's route path. */
export const KB_PATH = "/kb";

export interface PanelScope {
  wolf?: string;
  feature?: string;
}

/** An activity row is kept when no feature is in scope, or its target is the feature or one of `children`. */
export function activityInScope(row: { target?: { id: string } }, feature: string | undefined, children: readonly string[]): boolean {
  if (!feature) return true;
  const id = row.target?.id;
  return id !== undefined && (id === feature || children.includes(id));
}

/** An observation is kept when no feature is in scope, or its `feature` or `work` is it. */
export function observationInScope(o: { work?: string; feature?: string }, feature: string | undefined): boolean {
  return !feature || o.feature === feature || o.work === feature;
}

/** An observation belongs to the thread when a feature is in scope and it names that feature or one of its child items (`children`). Memory highlights these rows; it never hides the others. */
export function observationInThread(o: { work?: string; feature?: string }, feature: string | undefined, children: readonly string[]): boolean {
  if (!feature) return false;
  return observationInScope(o, feature) || (o.work !== undefined && children.includes(o.work));
}

/** The graph node a scope is: `thr:<wolf>/<feature>` for a feature thread, `wolf:<name>` for a wolf, none for All wolves. */
export function nodeForScope(scope: PanelScope): string | null {
  if (!scope.wolf) return null;
  return scope.feature ? `thr:${scope.wolf}/${scope.feature}` : `wolf:${scope.wolf}`;
}

/** "Open in Knowledge": the Knowledge page on `tab` with the scope's node selected, so it shows the same focus. */
export function knowledgeHref(tab: string | undefined, scope: PanelScope): string {
  const q = new URLSearchParams();
  if (tab) q.set("tab", tab);
  const node = nodeForScope(scope);
  if (node) q.set("focus", node);
  return `#${KB_PATH}${q.size ? `?${q.toString()}` : ""}`;
}

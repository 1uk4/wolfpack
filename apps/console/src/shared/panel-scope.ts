// The scope of the docked panel: which wolf (and which feature thread) its Activity, Memory and Knowledge views show. `{}` is All wolves.
// On the Knowledge page it lives in the hash query next to `tab`. Pure helpers.
/** The Knowledge page's route path. */
export const KB_PATH = "/kb";

export interface PanelScope { wolf?: string; feature?: string }

/** The scope in a page query. A feature names a thread of a wolf, so it is ignored without a wolf. */
export function scopeFromQuery(q: URLSearchParams): PanelScope {
	const wolf = q.get("wolf")?.trim();
	if (!wolf) return {};
	const feature = q.get("feature")?.trim();
	return feature ? { wolf, feature } : { wolf };
}

/** A copy of `q` with the scope params set to `scope` (cleared when absent); every other param is kept. */
export function scopeToQuery(q: URLSearchParams, scope: PanelScope): URLSearchParams {
	const out = new URLSearchParams(q);
	out.delete("wolf");
	out.delete("feature");
	if (scope.wolf) {
		out.set("wolf", scope.wolf);
		if (scope.feature) out.set("feature", scope.feature);
	}
	return out;
}

/** The chip text: "All wolves", "<wolf>", "<wolf> · <feature title or id>". */
export function scopeLabel(scope: PanelScope, featureTitle?: string): string {
	if (!scope.wolf) return "All wolves";
	return scope.feature ? `${scope.wolf} · ${featureTitle || scope.feature}` : scope.wolf;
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

/** The activity actor filter: a wolf in scope wins and locks the field; otherwise the typed value stands. */
export function actorFilter(typed: string | undefined, scope: PanelScope | undefined): { value: string | undefined; locked: boolean } {
	return scope?.wolf ? { value: scope.wolf, locked: true } : { value: typed, locked: false };
}

/** The panel address for a tab switch (`tab`) and/or a scope change (`scope`): the other half of the query is kept either way. */
export function panelHref(path: string, query: URLSearchParams, change: { tab?: string; scope?: PanelScope }): string {
	const q = change.scope ? scopeToQuery(query, change.scope) : new URLSearchParams(query);
	if (change.tab) q.set("tab", change.tab);
	return `#${path}?${q.toString()}`;
}

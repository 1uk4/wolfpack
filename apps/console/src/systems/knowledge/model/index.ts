// Types and pure state of this system.
export { entryHref, kbRefs, kbRelativeTime, workIdFromHref, type KbEntryDetail } from "./kb";
export { shouldGoBackOnEscape } from "./escape";
export {
	UNRESOLVED_HREF,
	entryBreadcrumb,
	entryFacts,
	entryRelated,
	groupBacklinks,
	headingSlug,
	parseWikilink,
	rewriteWikilinks,
	type BacklinkGroup,
	type EntryCrumb,
	type EntryFact,
	type RelatedLink,
} from "./entry-view";
export { changeKind, type ChangeKind } from "./change-kind";

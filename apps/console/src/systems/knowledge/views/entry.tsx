"use client";
// One entry: `#/kb/entry?id=<id>`. Breadcrumb, facts, body, Related and Backlinks. Ported logic from the old console's entry-reader (class c);
// the view is rebuilt on shared/ui/page. Read-only: Knowledge has no write at all.
import { ArrowLeft, ChevronRight, Network } from "lucide-react";
import { useEffect, useMemo, type ReactNode } from "react";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { loadOf } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { goTo } from "../../../shared/shell/route-seam";
import { StateBlock } from "../../../shared/ui/page";
import { useKbEntry, useReadingLocalCopy, type EntryResult } from "../hooks";
import { entryBreadcrumb, entryFacts, entryHref, entryRelated, groupBacklinks, rewriteWikilinks, shouldGoBackOnEscape, type KbEntryDetail } from "../model";
import { LocalCopyBanner } from "./banner";
import { KbMarkdown } from "./markdown";

const LABEL = "font-mono text-[11px] uppercase tracking-wide text-neutral-500";
const LINK = "inline-flex min-h-11 items-center underline underline-offset-2";

/** The address of the graph focused on an entry. */
const graphHref = (id: string): string => `#/kb?focus=ent:${encodeURIComponent(id)}`;

/** Esc goes back to where the entry was opened from, else to the Knowledge index. */
function goBack(): void {
  if ((window.history?.length ?? 0) > 1) window.history.back();
  else goTo("#/kb");
}

/** A related or backlink entry link: embedded in the viewer, a plain left click pushes the entry onto the viewer stack; a modified click or another button keeps the href. */
function pushOnClick(onOpen: ((d: { kind: string; id: string }) => void) | undefined, id: string) {
  return (e: React.MouseEvent<HTMLAnchorElement>): void => {
    if (!onOpen || e.button !== 0 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen({ kind: "kb", id });
  };
}

/** `embedded`: inside the Thread viewer panel: no pane header, no Esc-back, and links push through `onOpen`. */
export function EntryView({
  id,
  heading,
  embedded = false,
  onOpen,
}: {
  id: string;
  heading?: string | null;
  embedded?: boolean;
  onOpen?: (d: { kind: string; id: string }) => void;
}): ReactNode {
  const q = useKbEntry(id);
  const load = loadOf(q);
  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent): void => {
      if (shouldGoBackOnEscape(e, document, false)) {
        e.preventDefault();
        goBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded]);
  const local = useReadingLocalCopy();
  // In a pane the title and "Open in graph" live in the pane header (as the old top bar had them); outside one the view draws them itself.
  const inPane = useHasPaneHeader() && !embedded;
  const openInGraph = (
    <a href={graphHref(id)} className="inline-flex min-h-11 items-center gap-1 text-sm underline underline-offset-2">
      <Network aria-hidden="true" className="size-4" />
      Open in graph
    </a>
  );
  usePaneHeader(inPane ? { title: load.status === "ready" && load.data.kind === "ready" ? load.data.entry.title : id, actions: openInGraph } : {});
  return (
    <section className="flex flex-col pb-6" data-testid="entry-page" data-entry={id}>
      {inPane || embedded ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
          <a href="#/kb" className="inline-flex min-h-11 items-center gap-1 text-sm text-neutral-500 hover:underline">
            <ArrowLeft aria-hidden="true" className="size-4" />
            Knowledge
          </a>
          {openInGraph}
        </div>
      )}
      {local ? <LocalCopyBanner /> : null}
      <QueryView load={load} loadingText="Loading entry…" onRetry={q.refresh}>
        {(r) => <Result id={id} r={r} local={local} showTitle={!inPane} heading={heading ?? null} onOpen={embedded ? onOpen : undefined} />}
      </QueryView>
    </section>
  );
}

function Result({
  id,
  r,
  local,
  showTitle,
  heading,
  onOpen,
}: {
  id: string;
  r: EntryResult;
  local: boolean;
  showTitle: boolean;
  heading: string | null;
  onOpen: ((d: { kind: string; id: string }) => void) | undefined;
}): ReactNode {
  if (r.kind === "unavailable") return <StateBlock kind="error" text="The knowledge base is unavailable: no wolf can read it right now." />;
  if (r.kind === "not_found") return <StateBlock kind="empty" text={local ? `Not in the local copy: ${id}` : `No entry ${id} in the knowledge base.`} />;
  return <Body entry={r.entry} showTitle={showTitle} heading={heading} onOpen={onOpen} />;
}

function Body({
  entry,
  showTitle,
  heading,
  onOpen,
}: {
  entry: KbEntryDetail;
  showTitle: boolean;
  heading: string | null;
  onOpen: ((d: { kind: string; id: string }) => void) | undefined;
}): ReactNode {
  // A thin entry from the hub may lack these fields: default them before any model call.
  const raw = entry.body ?? "";
  const wikilinks = useMemo(() => entry.wikilinks ?? [], [entry.wikilinks]);
  const frontmatter = entry.frontmatter ?? {};
  const crumbs = entryBreadcrumb({ ...entry, frontmatter });
  const facts = entryFacts(frontmatter);
  const related = entryRelated(frontmatter);
  const backlinks = groupBacklinks(entry.backlinks ?? []);
  const body = useMemo(() => rewriteWikilinks(raw, wikilinks), [raw, wikilinks]);
  // `&h=<slug>` (a wikilink to [[x#Heading]]): once the body is on screen, scroll to the heading with that id.
  useEffect(() => {
    if (heading) document.getElementById(heading)?.scrollIntoView?.();
  }, [heading, body]);
  // `/kb/entry/<id>` and `/kb/work/<id>` written in a body are old console paths: they go to the new addresses.
  const onLink = (href: string): void => {
    const m = /^\/kb\/(entry|work)\/([^/?#]+)$/.exec(href);
    if (m?.[2]) {
      const target = decodeURIComponent(m[2]);
      if (onOpen) return onOpen({ kind: m[1] === "entry" ? "kb" : "work", id: target });
      goTo(m[1] === "entry" ? entryHref(target) : `#/work?id=${encodeURIComponent(target)}`);
    } else goTo(`#${href}`);
  };
  return (
    <article className="px-4 pt-2">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 font-mono text-xs text-neutral-500">
        {crumbs.map((c, i) => (
          <span key={`${c.kind}:${c.label}`} className="flex items-center gap-1" data-crumb={c.kind}>
            {i > 0 ? <ChevronRight aria-hidden="true" className="size-3" /> : null}
            {c.label}
          </span>
        ))}
      </nav>
      {showTitle ? <h1 className="mt-1 text-lg font-medium">{entry.title}</h1> : null}
      {facts.length > 0 ? (
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {facts.map((f) => (
            <div key={f.key} data-fact={f.key}>
              <dt className={LABEL}>{f.key}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="mt-4">
        <KbMarkdown text={body} raw={raw} onLink={onLink} />
      </div>
      {related.length > 0 ? (
        <section aria-label="Related" className="mt-6 border-t border-neutral-500/20 pt-3" data-section="related">
          <h2 className={`${LABEL} mb-1`}>Related</h2>
          <ul className="text-sm">
            {related.map((r) => (
              <li key={`${r.target}:${r.relation}`}>
                <a href={entryHref(r.target)} onClick={pushOnClick(onOpen, r.target)} className={LINK}>
                  {r.target}
                </a>
                <span className="ml-2 font-mono text-xs text-neutral-500">{r.relation}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {backlinks.length > 0 ? (
        <section aria-label="Backlinks" className="mt-6 border-t border-neutral-500/20 pt-3" data-section="backlinks">
          <h2 className={`${LABEL} mb-1`}>Backlinks</h2>
          {backlinks.map((g) => (
            <div key={g.via} className="mb-2" data-via={g.via}>
              <h3 className="font-mono text-xs text-neutral-500">via {g.via}</h3>
              <ul className="text-sm">
                {g.items.map((b) => (
                  <li key={`${b.id}:${b.relation ?? ""}`}>
                    <a href={entryHref(b.id)} onClick={pushOnClick(onOpen, b.id)} className={LINK}>
                      {b.title}
                    </a>
                    {b.relation ? <span className="ml-2 font-mono text-xs text-neutral-500">{b.relation}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
    </article>
  );
}

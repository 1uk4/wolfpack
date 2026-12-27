"use client";
import { useState, type ReactNode } from "react";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { hashRoute, type PanelViewProps } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, PageHeader, StateBlock } from "../../../shared/ui/page";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import { useWolfNames } from "../../../shared/wolf-names";
import { topicFacts } from "../../../shared/memory-models";
import { useKeepLocal, useMemoryTopic, useMemoryTopics, usePromote } from "../hooks";
import { sectionOf } from "../model";
import { MemoryBody } from "./panel";

/** The Memory tab of the docked panel: the wolf picker and the memory body, no page header. State is local (the address belongs to the page). */
export function MemoryPanel({ scope }: PanelViewProps = {}): ReactNode {
  const wolves = useWolfNames();
  const [picked, setPicked] = useState<string | null>(null);
  const [section, setSection] = useState(sectionOf(saved()));
  const [node, setNode] = useState<string | null>(null);
  const wolf = scope?.wolf ?? picked ?? wolves.data?.[0] ?? null;
  return (
    <div className="-mx-4 flex flex-col gap-2">
      {!scope?.wolf && wolves.data && wolves.data.length > 1 ? (
        <div className="flex flex-wrap gap-2 px-4 pt-2" role="group" aria-label="Wolf">
          {wolves.data.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={w === wolf}
              className="min-h-11 rounded-md px-3 text-sm aria-pressed:bg-foreground/10"
              onClick={() => setPicked(w)}
            >
              {w}
            </button>
          ))}
        </div>
      ) : null}
      {wolf ? (
        <MemoryBody wolf={wolf} section={section} setSection={setSection} node={node} setNode={setNode} feature={scope?.feature} />
      ) : (
        <StateBlock kind="empty" text="No wolves yet." />
      )}
    </div>
  );
}

const SECTION_KEY = "memory-panel-section";

/** `#/memory?wolf=<name>&section=observations|topics`: the wolf's pool, its observations by work item, and its session topics. */
export function MemoryPage(): ReactNode {
  const q = useHashQuery();
  const wolves = useWolfNames();
  const section = sectionOf(q.get("section") ?? saved());
  const wolf = q.get("wolf") ?? wolves.data?.[0] ?? null;
  usePaneHeader({ status: wolf ? <span className="text-xs text-muted-foreground">{wolf}</span> : undefined });
  const go = (next: Record<string, string>): void => goTo(hashRoute("/memory", { ...(wolf ? { wolf } : {}), section, ...next }));
  return (
    <section className="flex flex-col pb-6">
      <PageHeader title="Status" />
      {wolves.data && wolves.data.length > 1 ? (
        <div className="flex flex-wrap gap-2 px-4 pb-2" role="group" aria-label="Wolf">
          {wolves.data.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={w === wolf}
              className="min-h-11 rounded-md px-3 text-sm aria-pressed:bg-foreground/10"
              onClick={() => go({ wolf: w })}
            >
              {w}
            </button>
          ))}
        </div>
      ) : null}
      {wolf ? (
        <MemoryBody
          wolf={wolf}
          section={section}
          setSection={(s) => {
            try {
              localStorage.setItem(SECTION_KEY, s);
            } catch {
              /* private mode */
            }
            go({ section: s });
          }}
          node={q.get("node")}
          setNode={(n) => go({ node: n ?? "" })}
        />
      ) : (
        <StateBlock kind="empty" text="No wolves yet." />
      )}
    </section>
  );
}

function saved(): string | null {
  try {
    return localStorage.getItem(SECTION_KEY);
  } catch {
    return null;
  }
}

/** `#/memory/topic?wolf=<name>&id=<topic>`: one session topic with its facts, Promote, Keep local and its markdown (the Knowledge look). */
export function MemoryTopicPage(): ReactNode {
  const q = useHashQuery();
  const wolf = q.get("wolf");
  const id = q.get("id");
  const body = useMemoryTopic(wolf, id);
  const topics = useMemoryTopics(wolf);
  const keep = useNoticed(useKeepLocal());
  const prom = useNoticed(usePromote());
  usePaneHeader({ status: body.data ? <span className="text-xs text-muted-foreground">{body.data.title}</span> : undefined });
  if (!wolf || !id) return <StateBlock kind="empty" text="No topic chosen." />;
  const row = topics.data ? [...topics.data.topics, ...topics.data.retired].find((t) => t.id === id) : undefined;
  return (
    <section className="flex flex-col gap-2 pb-6">
      <PageHeader
        title={body.data?.title ?? id}
        actions={
          <a className="text-sm" href={hashRoute("/memory", { wolf })}>
            Back to Memory
          </a>
        }
      />
      <QueryView load={loadOf(body)} loadingText="Loading topic…" onRetry={body.refresh}>
        {(t) => (
          <div className="flex flex-col gap-3 px-4">
            {row ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
                {topicFacts(row).map((f) => (
                  <div key={f.key} className="contents">
                    <dt className="text-muted-foreground">{f.key}</dt>
                    <dd>
                      {f.entryIds
                        ? f.entryIds.map((e) => (
                            <a key={e} className="mr-2" href={hashRoute("/kb/entry", { id: e })}>
                              {e}
                            </a>
                          ))
                        : f.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <div className="flex gap-2">
              <Button disabled={prom.busy} onClick={() => void prom.run({ wolf, ids: [id] }, "Promote started.")}>
                Promote
              </Button>
              <Button disabled={keep.busy} onClick={() => void keep.run({ wolf, id, keepLocal: !(row?.keepLocal ?? false) }, "")}>
                {row?.keepLocal ? "Keep local: on" : "Keep local"}
              </Button>
            </div>
            {prom.notice ? <p className="text-xs text-muted-foreground">{prom.notice.text}</p> : null}
            {keep.notice && !keep.notice.ok ? <p className="text-xs text-red-700 dark:text-red-400">{keep.notice.text}</p> : null}
            <KbMarkdown text={t.body} onLink={(h) => goTo(hashRoute(h))} />
          </div>
        )}
      </QueryView>
    </section>
  );
}

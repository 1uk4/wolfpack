"use client";
// The tab strip of a nav group: every system whose nav entry sits in the group is a tab (link to its route). The system named like the group
// (Work) comes first and reads "Items"; the Threads group has no system of its name, so its tabs keep their nav labels. The sidebar keeps one link per group; this is how the other pages of the group are reached.
import type { MouseEvent, ReactNode } from "react";
import type { NavGroup, SystemManifest } from "../manifest";
import { useLayoutOptional, usePaneIndex } from "../panes/pane-context";
import { useHasPaneHeader, usePaneHeader } from "../panes/pane-header";
import { useSystems } from "./systems-context";

export interface GroupTab {
  id: string;
  label: string;
  href: string;
}

/** The tabs of `group` in order: the group's own system first (as "Items"), then the others in manifest order. */
export function groupTabs(systems: readonly SystemManifest[], group: NavGroup): GroupTab[] {
  const tabs = systems.flatMap((s) =>
    s.nav.flatMap((n) => {
      const r = s.routes.find((x) => x.id === n.route);
      return n.group === group && r ? [{ own: s.id === group, tab: { id: n.route, label: s.id === group ? "Items" : n.label, href: `#${r.path}` } }] : [];
    }),
  );
  return [...tabs.filter((t) => t.own), ...tabs.filter((t) => !t.own)].map((t) => t.tab);
}

/**
 * The segmented switch for `group` (Items · Workspaces, Threads · Messages), `current` being the route id of the page showing it. A system switched
 * off in settings is left out, unless it is the page shown. Nothing when a single page is left. It rides in the pane header's status slot.
 */
export function GroupSwitch({ group, current }: { group: NavGroup; current: string }): ReactNode {
  const { systems, hidden } = useSystems();
  const items = groupTabs(
    systems.filter((s) => s.required || !hidden.includes(s.id) || s.routes.some((r) => r.id === current)),
    group,
  );
  const index = usePaneIndex();
  const layout = useLayoutOptional();
  if (items.length < 2) return null;
  // A plain click swaps the page inside this pane (the other system would otherwise open beside it); Back returns to the previous page.
  const swap = (e: MouseEvent<HTMLAnchorElement>, href: string): void => {
    if (index === null || !layout || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    layout.ctl.navigate(index, href.slice(1));
  };
  return (
    <nav aria-label={`${group} pages`} className="inline-flex shrink-0 items-center rounded-md border p-0.5 text-sm">
      {items.map((t) => (
        <a
          key={t.id}
          href={t.href}
          onClick={(e) => swap(e, t.href)}
          aria-current={t.id === current ? "page" : undefined}
          className="inline-flex min-h-11 items-center rounded px-3 text-foreground hover:bg-neutral-500/10 md:min-h-8 aria-[current=page]:bg-neutral-500/20 aria-[current=page]:font-medium"
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}

/** Puts the pair in the pane header (status slot). Renders nothing itself; with no pane header it draws the pair in place. */
export function HeaderGroupSwitch({ group, current }: { group: NavGroup; current: string }): ReactNode {
  const sw = <GroupSwitch group={group} current={current} />;
  usePaneHeader({ status: sw });
  return useHasPaneHeader() ? null : sw;
}

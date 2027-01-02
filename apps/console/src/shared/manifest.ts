import type { ComponentType, ReactNode } from "react";
import type { SidebarMachine } from "./pack/machine-groups";
import type { PanelScope } from "./panel-scope";

/** The systems of the new console (13-console.md §2). */
export const SYSTEM_IDS = [
  "workspace",
  "workspaces",
  "work",
  "needs-you",
  "pack",
  "thread",
  "messages",
  "memory",
  "knowledge",
  "usage",
  "loops",
  "graph",
  "activity",
  "settings",
  "updates",
] as const;
export type SystemId = (typeof SYSTEM_IDS)[number];

/** A hash-route path such as "/work". The address a user sees is `#/work` (see hashRoute). */
export interface RouteDef {
  /** Unique inside the system; nav and palette entries point at it. */
  id: string;
  path: string;
  title: string;
  /** The page. Absent: the shell shows its empty placeholder page (Thread until F13). */
  view?: ComponentType;
  /** Icon of the pane header and tab. */
  icon?: ComponentType<{ className?: string }>;
  /** How the page sits in a pane. Absent: the shell decides. */
  pane?: PaneSizing;
  /** Where links clicked inside this page open: "other" (default) opens in the other pane, "self" navigates the same pane. */
  linkTarget?: "other" | "self";
  /** Header parts the page declares (placeholder; the pane header task fills in the behaviour). */
  header?: PaneHeaderDecl;
}

export interface PaneSizing {
  width: { px: number } | { ratio: number };
  min?: number;
  max?: number;
}

/** Component refs for the pane header; all optional. */
export interface PaneHeaderDecl {
  status?: ComponentType;
  actions?: ComponentType;
  secondRow?: ComponentType;
}

/** The sidebar groups of the nav regroup (decision 0115). */
export type NavGroup = "threads" | "needs-you" | "work" | "loops" | "knowledge" | "settings";

export interface NavEntry {
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** A RouteDef id of this system. */
  route: string;
  /** "bar": shown in the phone bottom bar. Otherwise it sits in the phone's More sheet. The desktop sidebar lists every entry. */
  phone?: "bar";
  /** The nav group this entry belongs to. Not rendered yet. */
  group?: NavGroup;
}

/** What a panel view receives (the docked Knowledge panel hosts one view per plugin as a tab). */
export interface PanelViewProps {
  /** Which wolf (and feature thread) the panel shows; absent or `{}` is All wolves. */
  scope?: PanelScope;
  focusNode?: string;
  onFocusNode?(id: string): void;
  /** Rendered inside a docked side panel or sheet (which pads its content 1rem a side), not a pane. */
  docked?: boolean;
}

/** An optional tab a system contributes to the docked panel of its group. Not rendered yet. */
export interface PanelView {
  id: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  view: ComponentType<PanelViewProps>;
  order?: number;
}

export interface PaletteEntry {
  id: string;
  label: string;
  route: string;
}

/** A topic another system subscribes to, which this system reads (Graph reads pack.activity). */
export interface TopicDependency {
  system: SystemId;
  topic: string;
}

/**
 * A section a system adds to the Settings page. The Settings page lists the sections of every enabled system, in `order`
 * (default 100, ties keep system order), and hosts one at `#/settings?section=<systemId>.<id>`.
 */
export interface SettingsSection {
  /** Unique inside the system. The address uses `<systemId>.<id>`. */
  id: string;
  title: string;
  order?: number;
  view: ComponentType;
}

/** A tab of the Settings page (`?tab=<id>`). The view draws no page title when `embedded`. Hidden with the system. */
export interface SettingsTab {
  id: string;
  label: string;
  order: number;
  view: ComponentType<{ embedded?: boolean }>;
}

export type RouteHelpers = Record<string, (...args: string[]) => string>;

/**
 * Slots a system can contribute a view to (decision 0101). Graph renders every enabled system view of its slots and never imports the contributor.
 */
export interface SlotProps {
  /**
   * A reader body of the Thread viewer panel. Work and Knowledge contribute one each: the component declares the kind it reads with a static
   * `readerKind` ("work" or "kb"). It shows the item without page chrome, reports its title through `onTitle` and pushes a linked item with `onOpen`.
   */
  "viewer.reader": { kind: string; id: string; onTitle(title: string): void; onOpen(d: { kind: string; id: string }): void };
  /** One pane of a viewer host (Thread contributes it): the pane's back stack, header and reader body, for a host that is not the thread page (the graph page). `readers` maps a view kind to its `viewer.reader` view. */
  "viewer.pane": {
    wolf: string;
    threadId: string;
    pane: number;
    readers: Readonly<Record<string, ComponentType<SlotProps["viewer.reader"] & { kind: string }>>>;
  };
  /** The floating bar's paged ask sheet (Thread contributes it). The bar renders `useSlotViews(prefs, "chatbar.ask")` above its composer and never imports the contributor. */
  "chatbar.ask": { wolf: string; threadId: string };
  /** The Workspace panel beside a thread (Workspaces contributes it): that thread's change sets, live. `onClose` closes the column (or leaves the phone route). */
  "thread.workspace": { wolf: string; threadId: string; onClose(): void; sheet?: boolean };
  /** Actions on a work item's detail page (Loops contributes "Make it a loop"). `disabled` is the page's own write gate; `prompt` is the item's working document. */
  "work.actions": { id: string; title: string; domain: string; assignee?: string; prompt?: string; isLoop?: boolean; disabled: boolean; onDone?(): void };
  "sidebar.machines": { watch: boolean; onChange(machines: SidebarMachine[] | null): void };
  /** A machine row's load rings, and its graph as a full-width block after them: the row must wrap. */
  "sidebar.machine": { id: string };
  "sidebar.wolf": { wolf: string; show: "meta" | "ring" };
  /** `online` and `total` count wolves, the Den included. */
  "sidebar.footer": { online: number; total: number };
}
export type SlotName = keyof SlotProps;
export type SlotViews = { [S in SlotName]?: ComponentType<SlotProps[S]> };

/**
 * What a system registers with the shell. Switching a system off hides its nav and palette entries and stops its
 * `topics`, except a topic that an enabled system lists in `consumes`. Its routes still resolve.
 */
export interface SystemManifest<L extends RouteHelpers = RouteHelpers> {
  id: SystemId;
  label: string;
  /** Required systems cannot be switched off. */
  required: boolean;
  routes: readonly RouteDef[];
  /** Route helpers: other systems build cross-links with these and never import this system's folders. */
  links: L;
  nav: readonly NavEntry[];
  palette: readonly PaletteEntry[];
  /** SSE topics this system subscribes to. */
  topics: readonly string[];
  /** Topics of other systems this system reads. */
  consumes: readonly TopicDependency[];
  /** Views this system contributes to other systems slots (shown while this system is on). */
  slots: SlotViews;
  /** Sections this system adds to the Settings page. Hidden with the system. */
  settings?: readonly SettingsSection[];
  /** Tabs this system adds to the Settings page. */
  settingsTabs?: readonly SettingsTab[];
  /** A component that wraps the whole shell (every page, the sidebar, the bar): a system supplies a context there. Rendered for every system in manifest order. */
  host?: ComponentType<{ children: ReactNode }>;
  /** A tab in the docked panel of the nav group. */
  panel?: PanelView;
}

export function defineSystem<L extends RouteHelpers>(
  manifest: Omit<SystemManifest<L>, "palette" | "topics" | "consumes" | "slots"> &
    Partial<Pick<SystemManifest<L>, "palette" | "topics" | "consumes" | "slots">>,
): SystemManifest<L> {
  return { palette: [], topics: [], consumes: [], slots: {}, ...manifest };
}

/** A hash-route address: hashRoute("/work", { id: "alpha" }) is "#/work?id=alpha". Dynamic pages use query routes. */
export function hashRoute(path: string, query?: Record<string, string>): string {
  const qs = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : "";
  return `#${path}${qs}`;
}

"use client";
// The Settings page: a System Settings-style shell. `#/settings?page=<id>[&sub=<id>][&wolf=<name>]`. A sidebar (search, six groups, then Preferences)
// beside the page; on a phone the sidebar is the first screen and a page opens over it with a back chevron.
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  BookOpen,
  ChevronLeft,
  Contrast,
  Keyboard,
  LayoutGrid,
  MoveHorizontal,
  Package,
  Settings2,
  Share2,
  Workflow,
} from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { useSystems } from "../../../shared/shell/systems-context";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { StateBlock } from "../../../shared/ui/page";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { SettingsGoRow, SettingsGroup } from "../../../shared/ui/settings-rows";
import { dedupeExtras, landingFor, visiblePages, type PageDef } from "../model";
import { settingsSections } from "../model/index";
import { AppearanceSection } from "./appearance";
import { HowItWorks } from "./how-it-works";
import { HubSection } from "./hub";
import { KeyboardSection } from "./keyboard";
import { NotificationsSection } from "./notifications";
import { usePush } from "../../../shared/query/push-hooks";
import { PaneWidthsSection } from "./pane-widths";
import { PromptsSection } from "./prompts";
import { SkillsSection } from "./skills";

const hrefOf = (q: Record<string, string>): string => hashRoute("/settings", q);

const Group = SettingsGroup;
const GoRow = SettingsGoRow;

/** The sidebar tile for each page: a lucide icon (the wolf mark for Wolves) on a small rounded colour square, as in the approved mock-up. */
const TILES: Record<string, { bg: string; icon: ReactNode }> = {
  pack: { bg: "#0d9488", icon: <Package className="size-3.5" /> },
  wolves: { bg: "#7c3aed", icon: <WolfpackMark className="size-3.5" /> },
  skills: { bg: "#7c3aed", icon: <BookOpen className="size-3.5" /> },
  how: { bg: "#2563eb", icon: <Workflow className="size-3.5" /> },
  connections: { bg: "#d97706", icon: <ArrowLeftRight className="size-3.5" /> },
  workspaces: { bg: "#475569", icon: <LayoutGrid className="size-3.5" /> },
  usage: { bg: "#db2777", icon: <BarChart3 className="size-3.5" /> },
  appearance: { bg: "#64748b", icon: <Contrast className="size-3.5" /> },
  keyboard: { bg: "#64748b", icon: <Keyboard className="size-3.5" /> },
  "pane-widths": { bg: "#64748b", icon: <MoveHorizontal className="size-3.5" /> },
  notifications: { bg: "#64748b", icon: <Bell className="size-3.5" /> },
  graph: { bg: "#64748b", icon: <Share2 className="size-3.5" /> },
};
const Tile = ({ id }: { id: string }): ReactNode => {
  const t = TILES[id] ?? { bg: "#64748b", icon: <Settings2 className="size-3.5" /> };
  return (
    <span aria-hidden="true" style={{ background: t.bg }} className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-md text-white">
      {t.icon}
    </span>
  );
};

interface Resolved {
  title: string;
  /** Where the back chevron goes; null at the top of a page. */
  back: string | null;
  /** Fill the pane instead of the 720px column. */
  wide?: boolean;
  /** Width of the title row in px, when it is not the 720px column. */
  titleWidth?: number;
  body: ReactNode;
}

export function SettingsPage(): ReactNode {
  const { systems: all, hidden: off } = useSystems();
  const query = useHashQuery();
  const [search, setSearch] = useState("");
  const enabled = all.filter((s) => s.required || !off.includes(s.id));
  const tabs = new Map(enabled.flatMap((s) => s.settingsTabs ?? []).map((t) => [t.id, t.view]));
  const push = usePush().state.kind !== "hidden";
  const ids = new Set([...tabs.keys(), ...(push ? ["notifications"] : [])]);
  const pages = visiblePages(ids);
  const extras = dedupeExtras(settingsSections(all, off).filter((s) => s.system !== "settings"));

  const old = landingFor(query.get("tab"), query.get("section"));
  const asked = query.get("page") ?? old?.page ?? null;
  const sub = query.get("sub") ?? old?.sub ?? null;
  const wolf = query.get("wolf");
  const extra = extras.find((e) => e.key === (query.get("section") ?? ""));
  const page = pages.find((p) => p.id === asked) ?? null;
  const open = page ?? (extra ? ({ id: extra.key, label: extra.title, group: "prefs" } as PageDef) : null);
  const shown = open ?? pages[0]!;
  const Tab = (id: string): ComponentType<{ embedded?: boolean }> | undefined => tabs.get(id);
  const embed = (id: string): ReactNode => {
    const V = Tab(id);
    return V ? <V embedded /> : <StateBlock kind="empty" text="This page is turned off." />;
  };
  const own = hrefOf({ page: shown.id });

  const resolve = (): Resolved => {
    switch (shown.id) {
      case "pack": {
        if (sub === "updates") return { title: "Updates", back: own, body: embed("updates") };
        if (sub === "health") return { title: "Health", back: own, body: embed("pack-health") };
        if (sub === "this-device") return { title: "This device", back: own, body: embed("pack-this-device") };
        if (sub === "hub") return { title: "Hub", back: own, body: <HubSection /> };
        return {
          title: "Pack",
          back: null,
          body: (
            <>
              <Group>
                {tabs.has("updates") ? <GoRow href={hrefOf({ page: "pack", sub: "updates" })}>Updates</GoRow> : null}
                <GoRow href={hrefOf({ page: "pack", sub: "health" })}>Health</GoRow>
                <GoRow href={hrefOf({ page: "pack", sub: "this-device" })}>This device</GoRow>
                <GoRow href={hrefOf({ page: "pack", sub: "hub" })}>Hub</GoRow>
                <GoRow href={hrefOf({ page: "connections" })}>Keys</GoRow>
                <GoRow href={hrefOf({ page: "skills" })}>Pack-wide skills</GoRow>
              </Group>
              <div data-slot="pack-machine-cards" />
              {embed("pack")}
            </>
          ),
        };
      }
      case "wolves": {
        const connections = wolf ? query.get("connections") : null;
        if (wolf && connections !== null) {
          const demo = query.get("demo");
          const to = (more: Record<string, string>) => hrefOf({ page: "wolves", wolf, ...(demo ? { demo } : {}), ...more });
          return {
            title: `${wolf} · Connections`,
            back: connections === "list" ? to({}) : to({ connections: "list" }),
            body: embed("pack-wolves"),
          };
        }
        if (wolf)
          return {
            title: wolf,
            back: own,
            body: (
              <>
                <Group>
                  <GoRow href={hrefOf({ page: "skills", wolf })}>Skills of {wolf}</GoRow>
                </Group>
                {embed("pack-wolves")}
              </>
            ),
          };
        return {
          title: "Wolves",
          back: null,
          body: (
            <>
              <Group>
                <GoRow href={hrefOf({ page: "skills" })}>Skills</GoRow>
              </Group>
              {embed("pack-wolves")}
            </>
          ),
        };
      }
      case "skills":
        return { title: "Skills", back: null, body: <SkillsSection /> };
      case "how":
        if (sub === "prompts") return { title: "Prompts", back: own, body: <PromptsSection /> };
        return { title: "How it works", back: null, wide: true, body: <HowItWorks promptsHref={hrefOf({ page: "how", sub: "prompts" })} /> };
      case "connections":
        return {
          title: "Connections",
          back: null,
          body: (
            <>
              {embed("pack-keys")}
              {embed("pack-devices")}
              {embed("pack-send-keys")}
            </>
          ),
        };
      case "workspaces":
        return { title: "Workspaces & domains", back: null, body: embed("workspace") };
      case "usage":
        return { title: "Usage", back: null, wide: true, titleWidth: 1040, body: embed("usage") };
      case "appearance":
        return { title: "Appearance", back: null, body: <AppearanceSection /> };
      case "keyboard":
        return { title: "Keyboard", back: null, body: <KeyboardSection /> };
      case "pane-widths":
        return { title: "Pane widths", back: null, body: <PaneWidthsSection /> };
      case "notifications":
        return { title: "Notifications", back: null, body: <NotificationsSection /> };
      default: {
        const View = extra?.view;
        return { title: shown.label, back: null, body: View ? <View /> : <StateBlock kind="empty" text="No settings here." /> };
      }
    }
  };
  const r = resolve();
  const filtered = visiblePages(ids, search);
  const row = (p: { id: string; label: string; href: string }, badge?: ReactNode): ReactNode => (
    <a
      key={p.id}
      href={p.href}
      aria-current={p.id === shown.id ? "page" : undefined}
      className="mb-px flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-[5px] text-sm hover:bg-neutral-500/10 md:min-h-[33px] aria-[current=page]:bg-primary/15"
    >
      <Tile id={p.id} />
      <span className="min-w-0 flex-1 truncate">{p.label}</span>
      {badge}
    </a>
  );
  const group = (g: PageDef["group"]): ReactNode[] =>
    filtered
      .filter((p) => p.group === g)
      .map((p) => {
        const B = p.id === "pack" ? tabs.get("pack-pending-badge") : undefined;
        return row({ id: p.id, label: p.label, href: hrefOf({ page: p.id }) }, B ? <B /> : undefined);
      });
  const extraRows = search.trim() === "" ? extras.map((e) => row({ id: e.key, label: e.title, href: hrefOf({ section: e.key }) })) : [];
  const phoneOnList = !open && !asked && !sub;
  const hasPrefs = group("prefs").length + extraRows.length > 0;
  return (
    <section data-settings-page="" className="@container flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden md:h-full">
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
        <nav
          aria-label="Settings sections"
          className={`${phoneOnList ? "flex" : "hidden @2xl:flex"} h-full min-h-0 flex-col overflow-y-auto overflow-x-hidden p-2.5 max-md:pb-[calc(var(--bar-icon-room,0px)+0.625rem)] @2xl:w-60 @2xl:min-w-60 @2xl:shrink-0 @2xl:border-r @2xl:border-border`}
        >
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="mb-3 w-full min-h-11 rounded-lg border border-border bg-transparent px-2.5 text-sm md:min-h-8"
          />
          {group("main")}
          {hasPrefs ? <div className="mx-2 my-2.5 h-px bg-border" /> : null}
          {hasPrefs ? <div className="mx-2 mb-1.5 text-[11px] text-muted-foreground">Preferences</div> : null}
          {group("prefs")}
          {extraRows}
          {filtered.length === 0 ? <p className="px-3 text-sm text-muted-foreground">No match.</p> : null}
        </nav>
        <div className={`${phoneOnList ? "hidden @2xl:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col`}>
          <header className="h-[54px] shrink-0 border-b border-border px-4 @2xl:px-7">
            <div className="mx-auto flex h-full w-full items-center gap-2.5" style={{ maxWidth: r.titleWidth ?? 720 }}>
              <a
                href={r.back ?? "#/settings"}
                aria-label="Back"
                className={`${r.back ? "" : "@2xl:hidden"} inline-flex size-11 shrink-0 items-center justify-center`}
              >
                <ChevronLeft className="size-5" />
              </a>
              <h2 className="min-w-0 truncate text-[17px] font-semibold">{r.title}</h2>
              <div data-slot="settings-actions" className="ml-auto flex items-center gap-2">
                {shown.id === "pack" && tabs.has("pack-update-all")
                  ? (() => {
                      const V = tabs.get("pack-update-all")!;
                      return <V />;
                    })()
                  : null}
              </div>
            </div>
          </header>
          <div className="@container min-h-0 flex-1 overflow-auto px-4 py-6 max-md:pb-[calc(var(--bar-icon-room,0px)+1.5rem)] @2xl:px-7">
            <div className={r.wide ? "w-full" : "mx-auto w-full max-w-[720px]"}>{r.body}</div>
          </div>
        </div>
      </div>
    </section>
  );
}

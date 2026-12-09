"use client";
// The Settings page: a System Settings-style shell. `#/settings?page=<id>[&sub=<id>][&wolf=<name>]`. A sidebar (search, six groups, then Preferences)
// beside the page; on a phone the sidebar is the first screen and a page opens over it with a back chevron.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { useSystems } from "../../../shared/shell/systems-context";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { useHasPaneHeader } from "../../../shared/panes/pane-header";
import { PageHeader, StateBlock } from "../../../shared/ui/page";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { wolfColorStyle } from "../../../shared/wolf-color";
import { useWolfEntry, useWolfNames } from "../hooks";
import { loadOf } from "../../../shared/query/hooks";
import { landingFor, visiblePages, type PageDef } from "../model";
import { settingsSections } from "../model/index";
import { AppearanceSection } from "./appearance";
import { HubSection } from "./hub";
import { KeyboardSection } from "./keyboard";
import { ModelsSection } from "./models";
import { PaneWidthsSection } from "./pane-widths";
import { PromptsSection } from "./prompts";
import { WolvesSection as WolfModelsSection } from "./wolves";

const hrefOf = (q: Record<string, string>): string => hashRoute("/settings", q);

/** One inset row that opens a deeper page. */
function GoRow({ href, children, detail }: { href: string; children: ReactNode; detail?: ReactNode }): ReactNode {
	return (
		<a href={href} className="flex min-h-11 items-center gap-3 border-t border-border px-4 text-sm first:border-t-0 hover:bg-neutral-500/10">
			<span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
			{detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
			<ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
		</a>
	);
}

function Group({ title, children }: { title?: string; children: ReactNode }): ReactNode {
	return (
		<div className="mb-6">
			{title ? <h2 className="mx-1 mb-1.5 text-xs text-muted-foreground">{title}</h2> : null}
			<div className="overflow-hidden rounded-xl border border-border bg-card">{children}</div>
		</div>
	);
}

function WolfRow({ name }: { name: string }): ReactNode {
	const load = loadOf(useWolfEntry(name));
	const persona = load.status === "ready" ? (load.data.wolf.persona as { color?: string } | undefined) : undefined;
	return (
		<GoRow href={hrefOf({ page: "wolves", wolf: name })}>
			<span style={{ ...wolfColorStyle(persona?.color), color: "var(--wolf-accent)" }} className="inline-flex"><WolfpackMark className="size-5" /></span>
			{name}
		</GoRow>
	);
}

function WolvesRoot({ manage }: { manage: ReactNode }): ReactNode {
	const load = loadOf(useWolfNames());
	const names = load.status === "ready" ? load.data.wolves : null;
	return (
		<>
			{load.status === "ready" && names ? <Group>{names.map((n) => <WolfRow key={n} name={n} />)}</Group> : null}
			{load.status === "ready" && names === null ? <StateBlock kind="empty" text="Only the owner can change wolf settings." /> : null}
			{manage}
		</>
	);
}

interface Resolved {
	title: string;
	/** Where the back chevron goes; null at the top of a page. */
	back: string | null;
	body: ReactNode;
}

export function SettingsPage(): ReactNode {
	const { systems: all, hidden: off } = useSystems();
	const query = useHashQuery();
	const [search, setSearch] = useState("");
	const inPane = useHasPaneHeader();
	const enabled = all.filter((s) => s.required || !off.includes(s.id));
	const tabs = new Map(enabled.flatMap((s) => s.settingsTabs ?? []).map((t) => [t.id, t.view]));
	const pages = visiblePages(new Set(tabs.keys()));
	const extras = settingsSections(all, off).filter((s) => s.system !== "settings");

	const old = landingFor(query.get("tab"), query.get("section"));
	const asked = query.get("page") ?? old?.page ?? null;
	const sub = query.get("sub") ?? old?.sub ?? null;
	const wolf = query.get("wolf");
	const extra = extras.find((e) => e.key === (query.get("section") ?? ""));
	const page = pages.find((p) => p.id === asked) ?? null;
	const open = page ?? (extra ? ({ id: extra.key, label: extra.title, group: "prefs" } as PageDef) : null);
	const shown = open ?? pages[0]!;
	const Tab = (id: string): ComponentType<{ embedded?: boolean }> | undefined => tabs.get(id);
	const embed = (id: string): ReactNode => { const V = Tab(id); return V ? <V embedded /> : <StateBlock kind="empty" text="This page is turned off." />; };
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
							</Group>
							{/* Machine cards and "Update everything" land here in a later task; until then the machines list below is the existing one. */}
							<div data-slot="pack-machine-cards" />
							{embed("pack")}
						</>
					),
				};
			}
			case "wolves":
				if (wolf) return { title: wolf, back: own, body: <>{embed("pack-wolves")}<WolfModelsSection /></> };
				return { title: "Wolves", back: null, body: <WolvesRoot manage={Tab("pack-wolves") ? embed("pack-wolves") : null} /> };
			case "how":
				if (sub === "prompts") return { title: "Prompts", back: own, body: <PromptsSection /> };
				return {
					title: "How it works",
					back: null,
					body: (
						<>
							<StateBlock kind="empty" text="The map of what runs, on which model, with which prompt, is coming here." />
							<Group><GoRow href={hrefOf({ page: "how", sub: "prompts" })}>Prompts</GoRow></Group>
						</>
					),
				};
			case "connections":
				return { title: "Connections", back: null, body: <>{embed("pack-devices")}{embed("pack-keys")}</> };
			case "workspaces":
				return { title: "Workspaces & domains", back: null, body: embed("workspace") };
			case "usage":
				return { title: "Usage", back: null, body: embed("usage") };
			case "appearance":
				return { title: "Appearance", back: null, body: <AppearanceSection /> };
			case "keyboard":
				return { title: "Keyboard", back: null, body: <KeyboardSection /> };
			case "pane-widths":
				return { title: "Pane widths", back: null, body: <PaneWidthsSection /> };
			case "graph":
				return { title: "Graph", back: null, body: <Group><GoRow href="#/graph">Open the graph and its settings panel</GoRow></Group> };
			case "default-model":
				return { title: "Default model", back: null, body: <ModelsSection /> };
			default: {
				const View = extra?.view;
				return { title: shown.label, back: null, body: View ? <View /> : <StateBlock kind="empty" text="No settings here." /> };
			}
		}
	};
	const r = resolve();
	const filtered = visiblePages(new Set(tabs.keys()), search);
	const row = (p: { id: string; label: string; href: string }, mark?: ReactNode): ReactNode => (
		<a key={p.id} href={p.href} aria-current={p.id === shown.id ? "page" : undefined} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-primary/15 aria-[current=page]:font-medium">
			{mark}{p.label}
		</a>
	);
	const group = (g: PageDef["group"]): ReactNode[] => filtered.filter((p) => p.group === g).map((p) => row({ id: p.id, label: p.label, href: hrefOf({ page: p.id }) }));
	const extraRows = search.trim() === "" ? extras.map((e) => row({ id: e.key, label: e.title, href: hrefOf({ section: e.key }) })) : [];
	const phoneOnList = !open && !asked && !sub;
	return (
		<section className="flex flex-col pb-6">
			{inPane ? null : <PageHeader title="Settings" />}
			<div className="flex flex-col md:flex-row">
				<nav aria-label="Settings sections" className={`${phoneOnList ? "flex" : "hidden md:flex"} flex-col gap-1 p-2 md:w-60 md:shrink-0`}>
					<input type="search" aria-label="Search settings" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-2 min-h-11 rounded-lg border border-border bg-transparent px-3 text-sm" />
					{group("main")}
					{group("prefs").length + extraRows.length > 0 ? <div className="mx-3 mt-3 text-xs text-muted-foreground">Preferences</div> : null}
					{group("prefs")}
					{extraRows}
					{filtered.length === 0 ? <p className="px-3 text-sm text-muted-foreground">No match.</p> : null}
				</nav>
				<div className={`${phoneOnList ? "hidden md:block" : "block"} min-w-0 flex-1 px-4`}>
					<div className="flex min-h-11 items-center gap-1">
						<a href={r.back ?? "#/settings"} aria-label="Back" className={`${r.back ? "" : "md:hidden"} inline-flex size-11 items-center justify-center`}><ChevronLeft className="size-5" /></a>
						<h1 className="text-base font-medium">{r.title}</h1>
					</div>
					{r.body}
				</div>
			</div>
		</section>
	);
}


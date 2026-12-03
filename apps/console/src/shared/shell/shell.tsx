"use client";
import { Menu } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { NavEntry, SystemManifest } from "../manifest";
import { EmptyPage } from "../ui/empty-page";
import { useHashPath } from "./route-seam";

interface NavItem extends NavEntry {
	href: string;
	path: string;
}

function navItems(systems: readonly SystemManifest[]): NavItem[] {
	return systems.flatMap((s) =>
		s.nav.flatMap((n) => {
			const route = s.routes.find((r) => r.id === n.route);
			return route ? [{ ...n, href: `#${route.path}`, path: route.path }] : [];
		}),
	);
}

const link =
	"flex min-h-11 min-w-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-neutral-500/15 aria-[current=page]:font-medium";
const barLink = `${link} flex-1 flex-col justify-center gap-0 text-xs`;

function Page({ systems, path }: { systems: readonly SystemManifest[]; path: string }) {
	for (const s of systems) {
		const route = s.routes.find((r) => r.path === path);
		if (route) {
			const View = route.view;
			return View ? <View /> : <EmptyPage title={route.title} />;
		}
	}
	return <EmptyPage title="Wolfpack Console" note="Pick a section." />;
}

/** The shell: desktop sidebar and phone bottom bar, both built from the manifests. Pages are empty until F17. */
export function Shell({ systems }: { systems: readonly SystemManifest[] }): ReactNode {
	const path = useHashPath();
	const [more, setMore] = useState(false);
	const items = navItems(systems);
	const bar = items.filter((i) => i.phone === "bar");
	const rest = items.filter((i) => i.phone !== "bar");
	const current = (i: NavItem) => (i.path === path ? "page" : undefined);
	return (
		<div className="flex min-h-full flex-col md:flex-row">
			<nav aria-label="Sections" className="hidden w-56 shrink-0 flex-col gap-1 border-r border-neutral-500/20 p-2 md:flex">
				{items.map((i) => (
					<a key={i.href} href={i.href} aria-current={current(i)} className={link}>
						<i.icon className="size-4" />
						{i.label}
					</a>
				))}
			</nav>
			<main className="flex-1 pb-16 md:pb-0">
				<Page systems={systems} path={path} />
			</main>
			{more && (
				<div role="dialog" aria-label="More" className="fixed inset-x-0 bottom-14 flex flex-col gap-1 border-t border-neutral-500/20 bg-white p-2 md:hidden dark:bg-neutral-900">
					{rest.map((i) => (
						<a key={i.href} href={i.href} aria-current={current(i)} className={link} onClick={() => setMore(false)}>
							<i.icon className="size-4" />
							{i.label}
						</a>
					))}
				</div>
			)}
			<nav aria-label="Phone" className="fixed inset-x-0 bottom-0 flex h-14 items-stretch justify-around border-t border-neutral-500/20 bg-white md:hidden dark:bg-neutral-900">
				{bar.map((i) => (
					<a key={i.href} href={i.href} aria-current={current(i)} className={barLink}>
						<i.icon className="size-5" />
						{i.label}
					</a>
				))}
				<button type="button" aria-label="More" aria-expanded={more} onClick={() => setMore((v) => !v)} className={barLink}>
					<Menu className="size-5" />
					More
				</button>
			</nav>
		</div>
	);
}

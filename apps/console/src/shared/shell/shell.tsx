"use client";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { SystemManifest } from "../manifest";
import { PaneHost } from "../panes/pane-host";
import { PaneProvider } from "../panes/pane-context";
import { ChatBarHost } from "../chat-bar/chat-bar";
import { DesktopNoticeClicks } from "./desktop-notice-click";
import { NavCount } from "./nav-count";
import { NeedsYouNotify } from "./needs-you-notify";
import { RunawayNotifier } from "./runaway-notifier";
import { Sidebar, groupOfPath, isActive, sidebarNav } from "./sidebar";
import { StaleBuildWatch } from "../../systems/pack/views/pack-update";
import { WhatsNew } from "./whats-new";
import { applyOldLocation, useRoute } from "./route-seam";
import { useViewportVars } from "./use-viewport-vars";

const link =
  "flex min-h-11 min-w-11 items-center gap-2 rounded-md text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-neutral-500/15 aria-[current=page]:font-medium";
// Six tabs at 390 px: almost no side padding, so the longest label fits on one line.
const barLink = `${link} relative flex-1 flex-col justify-center gap-0 whitespace-nowrap px-0.5 text-xs`;

/** True from the `md` breakpoint (768px) up. False until known (no matchMedia: server, tests), which is the phone layout. */
function useDesktop(): boolean {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const on = () => setDesktop(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}

/**
 * The shell: desktop sidebar and phone bottom bar, both built from the manifests. Pages are empty until F17.
 * `notify` mounts the needs-you notifications once, whatever the layout; the list is the pinned section in the Threads list.
 */
function ShellFrame({
  systems,
  banner,
  pair,
  notify,
}: {
  systems: readonly SystemManifest[];
  /** The connection banner: pinned at the top of the content area. */ banner?: ReactNode;
  /** The pair page body. */ pair?: ReactNode;
  /** Raise the needs-you notifications (paired only). Not on the pair page. */ notify?: boolean;
}): ReactNode {
  const resolved = useRoute(systems);
  const desktop = useDesktop();
  useViewportVars();
  const path = resolved.kind === "route" ? resolved.route.path : "";
  useEffect(() => {
    applyOldLocation();
  }, []);
  const [sessions, setSessions] = useState(false); // the phone's full-screen sessions list, opened from the thread page
  const bar = sidebarNav(systems).map((i) => ({ ...i, href: `#${i.path}` }));
  const group = groupOfPath(systems, path);
  return (
    <div data-wp-shell className="flex h-app flex-col overflow-clip md:flex-row">
      {desktop && resolved.kind !== "pair" ? <Sidebar systems={systems} /> : null}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col not-has-[[data-bar]]:pt-safe md:pb-0!" style={{ paddingBottom: "var(--tab-bar-h)" }}>
        {banner}
        <PaneHost systems={systems} pair={pair} />
      </main>
      {/* The floating chat bar: once, above both panes, on every page and layout (it docks into the focused thread pane's slot). */}
      <ChatBarHost />
      {notify && resolved.kind !== "pair" ? <NeedsYouNotify /> : null}
      {/* Phone, on a thread: the old console's floating "Back to list" (the thread page has no header toggle of its own). */}
      {!desktop && !sessions && path === "/threads" ? (
        <button
          type="button"
          aria-label="Back to list"
          data-testid="mobile-back"
          onClick={() => setSessions(true)}
          className="fixed left-2 z-20 flex size-11 items-center justify-center rounded-full border bg-card/90 text-muted-foreground shadow-lg backdrop-blur"
          style={{ top: "calc(max(var(--safe-top), var(--banner-h, 0px)) + 0.5rem)" }}
        >
          <ArrowLeft className="size-5" aria-hidden="true" />
        </button>
      ) : null}
      {sessions && !desktop && resolved.kind !== "pair" ? <Sidebar systems={systems} variant="phone" onClose={() => setSessions(false)} /> : null}
      {resolved.kind !== "pair" ? (
        <>
          <RunawayNotifier />
          <DesktopNoticeClicks />
          <WhatsNew />
          <StaleBuildWatch />
        </>
      ) : null}
      <nav
        aria-label="Phone"
        style={{
          height: "var(--tab-bar-h)",
          paddingBottom: "var(--safe-bottom)",
          paddingLeft: "var(--safe-left)",
          paddingRight: "var(--safe-right)",
        }}
        className="fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around border-t border-neutral-500/20 bg-white md:hidden dark:bg-neutral-900"
      >
        {bar.map((i) => (
          <a key={i.href} href={i.href} aria-current={isActive(group, i.group)} className={barLink}>
            <i.icon className="size-5" />
            {i.label}
            {i.group === "needs-you" ? <NavCount className="absolute left-1/2 top-0.5 ml-1.5" /> : null}
          </a>
        ))}
      </nav>
    </div>
  );
}

/** The shell, inside the pane provider. Same props as ShellFrame. */
export function Shell(props: Parameters<typeof ShellFrame>[0]): ReactNode {
  return (
    <PaneProvider systems={props.systems}>
      {props.systems.reduceRight<ReactNode>((inner, s) => (s.host ? <s.host>{inner}</s.host> : inner), <ShellFrame {...props} />)}
    </PaneProvider>
  );
}

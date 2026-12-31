"use client";
import { useEffect, type ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { PageHeader, Tabs } from "../../../shared/ui/page";
import { Tabs as TabRow } from "../../../shared/ui/tabs";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { useHealth } from "../hooks";
import { healthSummary, SECTIONS, sectionOf } from "../model";
import { WolfPage } from "./wolves";
import { DomainsSection, ThisDeviceSection, HealthSection, MachinesSection, WolvesSection } from "./sections";
import { DevicesSection } from "./devices";
import { KeysSection } from "./keys";
import { SendKeysSection } from "./send-keys";

/** The Pack page: `#/pack?section=machines|wolves|devices|keys|health` (`&machine=<id>` picks the machine on Keys). Each section loads its own data and shows its own "as of" line. */
export function PackPage({ embedded = false, section: forced }: { embedded?: boolean; section?: string } = {}): ReactNode {
  const query = useHashQuery();
  // Under Settings, Domains is the Workspace tab and Updates is the Updates tab: a link asking for either goes there.
  const moved =
    embedded && !forced ? ({ domains: "workspace", updates: "updates" } as Record<string, string | undefined>)[query.get("section") ?? ""] : undefined;
  useEffect(() => {
    if (moved) goTo(hashRoute("/settings", { tab: moved }));
  }, [moved]);
  const section = forced ? sectionOf(new URLSearchParams({ section: forced })) : sectionOf(query);
  const health = useHealth().data;
  // In a pane the header already says "Pack"; the health line rides in its status slot, and the view draws no title of its own.
  const inPane = useHasPaneHeader() || embedded;
  usePaneHeader({ status: health ? <span className="text-xs text-muted-foreground">{healthSummary(health)}</span> : undefined });
  const own = embedded ? SECTIONS.filter((s) => s.id !== "domains") : SECTIONS;
  const tabs: { id: string; label: string; href: string }[] = own.map((s) => ({ id: s.id, label: s.label, href: hashRoute("/pack", { section: s.id }) }));
  if (!embedded) tabs.push({ id: "updates", label: "Updates", href: "#/pack/updates" });
  const body = (): ReactNode => {
    if (section === "wolves" && query.get("wolf")) return <WolfPage name={query.get("wolf")!} embedded={embedded} />;
    if (section === "wolves") return <WolvesSection embedded={embedded} />;
    if (forced === "devices") return <DevicesSection />;
    if (forced === "keys") return <KeysSection />;
    if (forced === "send-keys") return <SendKeysSection />;
    if (section === "keys")
      return (
        <>
          <KeysSection />
          <DevicesSection />
          <SendKeysSection />
        </>
      );
    if (section === "domains") return <DomainsSection />;
    if (section === "this-device") return <ThisDeviceSection />;
    if (section === "health") return <HealthSection />;
    return <MachinesSection />;
  };
  return (
    <section className="flex flex-col pb-6">
      {inPane ? null : <PageHeader title="Pack" />}
      {forced ? null : embedded ? (
        <TabRow
          label="Pack sections"
          items={tabs}
          value={section}
          onChange={(id) => goTo(hashRoute("/settings", { tab: "pack", section: id }))}
          compact
          className="px-4 pt-2"
        />
      ) : (
        <Tabs label="Pack sections" items={tabs} current={section} />
      )}
      {body()}
    </section>
  );
}

/** The Settings Workspace tab: Pack's domains section on its own. */
export const WorkspaceTab = (): ReactNode => <PackPage embedded section="domains" />;

/** The Pack sections as Settings pages: each is the Pack page forced to one section. */
export const SectionTabs = {
  machines: (): ReactNode => <PackPage embedded section="machines" />,
  wolves: (): ReactNode => <PackPage embedded section="wolves" />,
  devices: (): ReactNode => <PackPage embedded section="devices" />,
  keys: (): ReactNode => <PackPage embedded section="keys" />,
  sendKeys: (): ReactNode => <PackPage embedded section="send-keys" />,
  thisDevice: (): ReactNode => <PackPage embedded section="this-device" />,
  health: (): ReactNode => <PackPage embedded section="health" />,
};

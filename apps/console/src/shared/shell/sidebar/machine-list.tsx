"use client";
import type { ComponentType, ReactNode } from "react";
import type { SlotProps } from "../../manifest";
import type { SidebarMachine } from "../../pack/machine-groups";
import { sumAttention, type Attention } from "../../thread/attention";
import type { WolfLink } from "../../thread/thread-state";
import type { Group } from "./groups";
import { MachineRow } from "./machine-row";

type Item = { wolf: string; group?: Group };
type Bucket<T> = { machine: SidebarMachine | null; items: T[] };

const linkOf = (m: SidebarMachine): WolfLink => (m.online ? "online" : m.updating ? "updating" : "offline");

/** The wolf groups whose rows show, in screen order: without machines, `flat`. */
export function groupsOnScreen<T extends Item>(list: Bucket<T>[] | null, folded: (m: SidebarMachine | null) => boolean, flat: Group[]): Group[] {
  if (!list) return flat;
  return list.filter((b) => !folded(b.machine)).flatMap((b) => b.items.flatMap((i) => (i.group ? [i.group] : [])));
}

/** The wolves under their machine's heading; wolves with no machine come last, without one. */
export function MachineList<T extends Item>({
  list,
  folded,
  onToggle,
  renderItem,
  attention,
  openThread,
  Meters,
}: {
  list: Bucket<T>[];
  folded: (m: SidebarMachine | null) => boolean;
  onToggle: (id: string) => void;
  renderItem: (item: T) => ReactNode;
  attention: (item: T) => Attention;
  openThread: string | null;
  Meters: ComponentType<SlotProps["sidebar.machine"]> | undefined;
}): ReactNode {
  return list.map(({ machine, items }) => {
    const rows = items.map((i) => <div key={i.wolf}>{renderItem(i)}</div>);
    if (!machine)
      return (
        <div key="no-machine" className="mt-3">
          {rows}
        </div>
      );
    const shut = folded(machine);
    const link = linkOf(machine);
    const total = sumAttention(items.map(attention));
    return (
      <div key={machine.id}>
        <MachineRow
          machine={machine}
          link={link}
          folded={shut}
          onToggle={() => onToggle(machine.id)}
          holds={shut && openThread !== null && items.some((i) => i.group?.rows.some((r) => [r.t, ...r.kids].some((t) => t.id === openThread)))}
          // The machine's own Offline label already covers its wolves.
          below={shut ? { ...total, offline: link === "offline" ? 0 : total.offline } : undefined}
          Meters={Meters}
        />
        {shut ? null : <div className="ml-2.5">{rows}</div>}
      </div>
    );
  });
}

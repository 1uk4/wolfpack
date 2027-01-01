"use client";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import type { SlotProps } from "../../manifest";
import type { SidebarMachine } from "../../pack/machine-groups";
import { hasAttention, type Attention } from "../../thread/attention";
import type { WolfLink } from "../../thread/thread-state";
import { cn } from "../../ui/cn";
import { AwayLabel, RolledUp } from "./state-line";

/** A machine's heading: fold, name, the contributed meters (their graph wraps to its own line), and what waits inside while folded. */
export function MachineRow({
  machine,
  link,
  folded,
  onToggle,
  holds,
  below,
  Meters,
}: {
  machine: SidebarMachine;
  link: WolfLink;
  folded: boolean;
  onToggle: () => void;
  /** The open thread is folded away inside. */
  holds: boolean;
  below: Attention | undefined;
  Meters: ComponentType<SlotProps["sidebar.machine"]> | undefined;
}): ReactNode {
  const Chevron = folded ? ChevronRight : ChevronDown;
  return (
    <div
      data-testid="machine-row"
      data-machine={machine.id}
      aria-current={holds ? "true" : undefined}
      className={cn("mt-3 flex flex-wrap items-center gap-x-1.5 rounded-lg pr-2", holds && "bg-accent")}
    >
      <button
        type="button"
        data-testid="machine-fold"
        aria-expanded={!folded}
        aria-label={`${folded ? "Unfold" : "Fold"} ${machine.name}`}
        onClick={onToggle}
        className="-mr-1.5 flex min-h-9 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:w-11"
      >
        <Chevron className="size-3" aria-hidden="true" />
      </button>
      <span title={machine.name} className="ml-1.5 min-w-0 grow truncate text-[13px] text-muted-foreground">
        {machine.name}
      </span>
      {link !== "online" ? <AwayLabel link={link} /> : null}
      {Meters ? <Meters id={machine.id} /> : null}
      {hasAttention(below) ? (
        <div className="flex basis-full gap-1.5 pb-1 pl-6">
          <RolledUp attention={below} />
        </div>
      ) : null}
    </div>
  );
}

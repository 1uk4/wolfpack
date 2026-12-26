"use client";
// shadcn collapsible (MIT).
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";

export function Collapsible(props: ComponentProps<typeof CollapsiblePrimitive.Root>): ReactNode {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}
export function CollapsibleTrigger(props: ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger>): ReactNode {
  return <CollapsiblePrimitive.CollapsibleTrigger data-slot="collapsible-trigger" {...props} />;
}
export function CollapsibleContent(props: ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent>): ReactNode {
  return <CollapsiblePrimitive.CollapsibleContent data-slot="collapsible-content" {...props} />;
}

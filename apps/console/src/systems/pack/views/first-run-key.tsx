"use client";
// The first-run key page (work-wolfpack-HCuz3CM): a pack started by `wolfpack up` with no key asks for one before anything else. It is the same
// provider card as Settings → Connections, with no machine list. After a save the key list refreshes, no slot is needed any more and the shell shows.
import { PROVIDERS } from "@wolfpack/client/browser";
import type { ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { useHashPath } from "../../../shared/shell/route-seam";
import { useLocalKeys } from "../hooks";
import { LocalProviderCard } from "./keys";

/** The shell's first screen: the key page while a needed slot of a local pack has no key, otherwise the shell itself. */
export function FirstRunGate({ children }: { children: ReactNode }): ReactNode {
  const row = useLocalKeys().data?.find((r) => r.needed && !r.set);
  const provider = row ? PROVIDERS.find((p) => p.slots.some((s) => s.id === row.slot)) : undefined;
  const path = useHashPath();
  // Settings → Connections stays reachable from this page ("Manage all keys"): the shell renders for it.
  if (!row || !provider || path === "/settings") return children;
  return (
    <div data-testid="first-run-key" className="flex min-h-app flex-col items-center gap-3.5 px-3 py-8 md:py-14">
      <h1 className="text-xl font-semibold">Paste your API key to start</h1>
      <div className="w-full max-w-lg">
        <LocalProviderCard
          provider={{
            id: provider.id,
            name: provider.name,
            slot: row.slot,
            keyUrl: provider.keyUrl,
            capabilities: provider.capabilities,
          }}
          set={false}
          headingLevel="h1"
        />
      </div>
      <a
        href={hashRoute("/settings", { page: "connections" })}
        className="inline-flex min-h-11 items-center text-muted-foreground underline underline-offset-2"
      >
        Manage all keys
      </a>
    </div>
  );
}

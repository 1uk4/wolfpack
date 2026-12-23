"use client";
import type { Decision } from "../../../shared/query/kb-decisions";
import { createContext, useContext, useEffect, useState } from "react";

/** How a row finds a KB entry: its title (the page reads it through the SDK) and its address. Without a provider the entry id shows and is not a link. */
export interface EntryLookup {
  title: (id: string) => Promise<string | undefined>;
  href: (id: string) => string;
}
export const EntryLookupContext = createContext<EntryLookup | null>(null);

/** The title of a KB entry; undefined while loading, unknown or with no provider (the caller falls back to the id). */
export function useEntryTitle(id: string | undefined): string | undefined {
  const load = useContext(EntryLookupContext)?.title;
  const [title, setTitle] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!id || !load) return;
    let live = true;
    load(id).then(
      (t) => {
        if (live && t) setTitle(t);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id, load]);
  return title;
}

/** The hub's curator decisions for the domains shown (GET /v1/kb/activity); the promote rows read their outcome here. */
export const DecisionsContext = createContext<readonly Decision[]>([]);

"use client";
import { LoadingState } from "../../../shared/ui/states";
import type { ReactNode } from "react";
import { parseHash } from "../../../shared/shell/hash-router";
import { useHashPath, useHashQuery } from "../../../shared/shell/route-seam";
import type { ThreadApi } from "../api";
import { useThreadApi } from "../hooks";
import { HeaderGroupSwitch } from "../../../shared/shell/group-tabs";
import { Sidebar } from "../../../shared/shell/sidebar";
import { ThreadPageHost } from "./thread-page-host";

/** `#/threads` is the list; `#/threads?id=<thread>` is one thread (the list is the sidebar's, grouped by wolf). Pure given the api. */
export function ThreadsRoute({ api, hash }: { api: ThreadApi; hash: string }): ReactNode {
  const { query } = parseHash(hash);
  const id = query.get("id");
  // The host stays mounted on the list too (every kept view hidden), so thread -> list -> thread keeps the cache.
  return (
    <>
      <ThreadPageHost api={api} id={id} hash={hash} />
      {!id && (
        <>
          <HeaderGroupSwitch group="threads" current="threads" />
          <Sidebar systems={[]} variant="page" onlyWolf={query.get("wolf") ?? undefined} />
        </>
      )}
    </>
  );
}

/** The /threads page: the adapter for the hub's thread source, from the thread hooks. */
export function ThreadsPage(): ReactNode {
  const path = useHashPath();
  const q = useHashQuery().toString();
  const hash = `#${path}${q ? `?${q}` : ""}`;
  const api = useThreadApi();
  if (!api) return <LoadingState label="Loading threads…" />;
  return <ThreadsRoute api={api} hash={hash} />;
}

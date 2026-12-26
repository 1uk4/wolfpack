"use client";
// Messages' hooks: the only thing its views call for data.
import type { WolfMessage } from "@wolfpack/protocol";
import { useSyncExternalStore } from "react";
import { useRuntime } from "../../shared/app/app";
import { loadOf, useServiceQuery, type Load } from "../../shared/query/hooks";
import { MESSAGES_LIMIT, queries } from "./service";

export { MESSAGES_LIMIT };

export function useMessages(wolf?: string, status?: string): { load: Load<WolfMessage[]>; reload: () => Promise<void> } {
  const q = useServiceQuery(queries.messages(useRuntime().client.api, wolf, status));
  return { load: loadOf(q), reload: q.refresh };
}

/** True on a pack started by `wolfpack up`: there is no hub, so there is no message log. */
export function useLocalPack(): boolean {
  const { auth } = useRuntime();
  return useSyncExternalStore(auth.subscribe, auth.get, auth.get).local === true;
}

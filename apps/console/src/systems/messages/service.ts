// Messages' data service: the query key, the queryFn that calls the SDK and the events that make the lists stale. Nothing here reads the route or the runtime.
import type { QueryKey } from "@tanstack/react-query";
import type { WolfMessage } from "@wolfpack/protocol";
import { setTypeSupported } from "../../shared/events/capabilities";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { devMessages } from "./model/dev-messages";

export const keys = {
  messagesAll: ["messages"] as const,
  messages: (wolf?: string, status?: string): QueryKey => ["messages", wolf ?? "", status ?? ""],
};

const MESSAGE_EVENTS = "message.*";

/** A message was posted, promoted, decided or delivered: read the lists again (the event carries no text). */
export const messagesEvents: ServiceEvents = { topics: { messages: { keys: () => [keys.messagesAll] } } };

/** The most GET /v1/messages hands out at once (it has no cursor). */
export const MESSAGES_LIMIT = 200;

export const queries = {
  /** Wolf-to-wolf messages, newest first, filtered by the hub (`wolf` matches sender or recipient). */
  messages: (api: Api, wolf?: string, status?: string): QueryDef<WolfMessage[]> => ({
    queryKey: keys.messages(wolf, status),
    queryFn: async ({ signal }) => {
      const dev = devMessages();
      if (dev) return dev;
      const query = { limit: MESSAGES_LIMIT, ...(wolf ? { wolf } : {}), ...(status ? { status } : {}) };
      const r = await api.messages.list({ query }, { signal });
      setTypeSupported(MESSAGE_EVENTS, r.live === true);
      return r.messages;
    },
  }),
};

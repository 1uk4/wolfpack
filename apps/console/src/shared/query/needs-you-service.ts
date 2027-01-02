// The needs-you service (decision 0105): what waits for the owner (GET /v1/needs-you) and clearing a loop's entry. It lives with the
// shared query layer, not in a system, because the bell is the shell's and works with any system switched off. The list keeps a device copy, so the
// bell can show what was waiting while the hub is out of reach (the bell turns the actions off on a stored copy). Nothing here reads the route.
import type { QueryKey } from "@tanstack/react-query";
import type { Answer, Api } from "../sdk";
import type { ServiceEvents } from "./event-bridge";
import type { MutationDef, QueryDef } from "./hooks";
import { toolAskKeys } from "./tool-asks-service";

export type NeedsYouList = Answer<Api["needsYou"]["list"]>;

/** The hub topic that maps to needs-you.changed (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

export const keys = {
  list: (): QueryKey => ["needs-you", "list"],
};

// Oldest first: a smaller page would never reach a new item behind the ones already waiting. 200 is the schema's maximum.
const LIMIT = 200;

/** Tool calls and message requests are sent only to a client that asks. An older hub refuses a value it does not know, and has none to send. */
async function list(api: Api, signal: AbortSignal, pages = 1): Promise<NeedsYouList> {
  let include: "tool_call" | "message" | undefined = "tool_call";
  let held: "1" | undefined = "1";
  const read = (cursor?: string) =>
    api.needsYou.list({ query: { limit: LIMIT, ...(include ? { include } : {}), ...(held ? { held } : {}), ...(cursor ? { cursor } : {}) } }, { signal });
  let answer: NeedsYouList;
  for (;;) {
    try {
      answer = await read();
      break;
    } catch (e) {
      if ((!held && !include) || (e as { code?: string } | null)?.code !== "invalid_request") throw e;
      if (held) held = undefined;
      else include = include === "tool_call" ? "message" : undefined;
    }
  }
  for (let n = 1; n < pages && answer.next; n++) {
    const page = await read(answer.next);
    answer = { ...page, items: [...answer.items, ...page.items] };
  }
  return answer;
}

export const queries = {
  list: (api: Api): QueryDef<NeedsYouList> => ({ queryKey: keys.list(), queryFn: ({ signal }) => list(api, signal), meta: { persist: true } }),
  /** The first `pages` pages as one list. Its key is under the list's, so whatever rereads the list rereads it. */
  pages: (api: Api, pages: number): QueryDef<NeedsYouList> => ({
    queryKey: [...keys.list(), pages],
    queryFn: ({ signal }) => list(api, signal, pages),
  }),
};

export const mutations = {
  /** The owner's Send or ✕ on a wolf message row. The row says how it went at once; the list is read again for the page and the chat's count. */
  decideMessage: (api: Api): MutationDef<{ id: string; action: "send" | "decline" }, { message: { status: string } }> => ({
    mutationFn: ({ id, action }) => (action === "send" ? api.messages.send({ path: { id } }) : api.messages.decline({ path: { id }, body: {} })),
    invalidate: () => [keys.list()],
    invalidateOnError: () => [keys.list()],
  }),
  /** Dismisses a loop's needs-you item (POST /v1/work/:id/loop/attention/clear). */
  clearLoop: (api: Api): MutationDef<{ workId: string }, unknown> => ({
    mutationFn: (v) => api.work.clearLoopAttention({ path: { id: v.workId } }),
    invalidate: () => [keys.list()],
    invalidateOnError: () => [keys.list()],
  }),
};

export const events: ServiceEvents = {
  topics: {
    [NEEDS_YOU_TOPIC]: { keys: () => [keys.list(), toolAskKeys.all] },
    // An approval or graduation settles a pending request, so the count drops with it (the hub's own needs-you frame may lag or be missed).
    "work.items": { keys: (ev) => (ev.type === "work.graduated" || ev.type === "request.decided" || ev.type === "stream.resync" ? [keys.list()] : []) },
  },
};
export const needsYouEvents = events;

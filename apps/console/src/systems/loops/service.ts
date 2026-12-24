// Loops' service: the loop list (GET /v1/loops), one loop's runs, today's runs of several loops, and the writes through the Work API.
import type { CreateWorkRequest } from "@wolfpack/protocol";
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { mapLoop, mapRun, type LoopItem, type LoopSettings, type Run } from "./model";

export const keys = {
  list: (): QueryKey => ["loops", "list"],
  runs: (id: string): QueryKey => ["loops", "runs", id],
  today: (ids: string): QueryKey => ["loops", "today", ids],
};

const refreshWithWork = (): QueryKey[] => [["loops"], ["work"]];

/** The loops and the owner's time zone: every time on the page is shown in it. */
export interface LoopsData {
  timezone: string;
  items: LoopItem[];
}

export interface LoopWrite {
  loop: Pick<LoopSettings, "repeat" | "whenBusy" | "ifOffline" | "dropAfterMinutes">;
  durationMinutes: number;
}
export interface SaveLoopInput {
  id: string;
  write: LoopWrite;
  /** The new Prompt section text; sent when it differs from `prev.prompt` (or there is no `prev`). */
  prompt?: string;
  /** What the editor started from: only the parts that differ are written. Absent: write everything (making an item a loop). */
  prev?: { write: LoopWrite; prompt?: string };
  /** Making an item a loop: write `prompt` only when the item has no `## Prompt` section yet. */
  promptIfMissing?: boolean;
}
export interface NewLoop {
  title: string;
  domain: string;
  wolf: string;
  prompt: string;
  settings: LoopSettings;
}

type LoopBlock = NonNullable<CreateWorkRequest["loop"]>;
type PatchBody = Parameters<Api["work"]["update"]>[0]["body"];

/** One single-field PATCH: reads the item (etag, current state), builds the body, writes with If-Match; a 412 is read again and retried once. The hub's refusal (403 owner-only, 400/422) rejects with its own message. */
async function patchWork(api: Api, id: string, build: (item: Record<string, unknown>) => PatchBody | null): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const got = await api.work.get({ path: { id } });
    if (!got.etag) throw new Error("The item has no etag to write against.");
    const body = build(got.item as Record<string, unknown>);
    if (!body) return;
    try {
      await api.work.update({ path: { id }, body }, { ifMatch: got.etag });
      return;
    } catch (e) {
      if (attempt === 0 && (e as { code?: string } | null)?.code === "precondition_failed") continue;
      throw e;
    }
  }
}

const sameLoop = (a: LoopWrite["loop"], b: LoopWrite["loop"]): boolean =>
  a.repeat === b.repeat && a.whenBusy === b.whenBusy && a.ifOffline === b.ifOffline && a.dropAfterMinutes === b.dropAfterMinutes;
const hasPromptSection = (item: Record<string, unknown>): boolean => typeof item.body === "string" && /^## Prompt\s*$/m.test(item.body);

/** Save = up to three sequential PATCHes, each with a fresh etag: the Prompt section, the cap (schedule minutes), then the loop block, so an enabled loop never exists without its prompt. Unchanged parts are not sent. */
export async function saveLoopWrites(api: Api, v: SaveLoopInput): Promise<void> {
  const { id, write, prev } = v;
  if (v.prompt !== undefined && v.prompt !== prev?.prompt) {
    const text = v.prompt;
    await patchWork(api, id, (item) => (v.promptIfMissing && hasPromptSection(item) ? null : { section: { name: "Prompt", text } }));
  }
  if (!prev || prev.write.durationMinutes !== write.durationMinutes) {
    await patchWork(api, id, () => ({ schedule: { minutes: write.durationMinutes } }));
  }
  if (!prev || !sameLoop(prev.write.loop, write.loop)) {
    await patchWork(api, id, (item) => {
      const cur = (item as { loop?: { enabled?: boolean; lastRun?: LoopBlock["lastRun"] } }).loop;
      const { repeat, whenBusy, ifOffline, dropAfterMinutes } = write.loop;
      return {
        loop: {
          repeat,
          whenBusy,
          ifOffline,
          enabled: cur?.enabled ?? true,
          ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}),
          lastRun: cur?.lastRun ?? null,
        },
      };
    });
  }
}

export async function setLoopEnabled(api: Api, id: string, enabled: boolean): Promise<void> {
  await patchWork(api, id, (item) => {
    const cur = (item as { loop?: Partial<LoopBlock> }).loop;
    if (!cur?.repeat) throw new Error("This item is not a loop.");
    return {
      loop: {
        repeat: cur.repeat,
        whenBusy: cur.whenBusy ?? "wait",
        ifOffline: cur.ifOffline ?? "skip",
        ...(cur.dropAfterMinutes !== undefined ? { dropAfterMinutes: cur.dropAfterMinutes } : {}),
        enabled,
        lastRun: cur.lastRun ?? null,
      },
    };
  });
}

const PAGE = 200;
const MAX_PAGES = 25;
/** The id of the domain's standing initiative titled exactly "Loops". */
async function findLoopsInitiative(api: Api, domain: string): Promise<string | undefined> {
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await api.work.list({ query: { fields: "summary", limit: PAGE, ...(cursor ? { cursor } : {}) } });
    const hit = page.items.find((i) => i.domain === domain && i.kind === "initiative" && i.title === "Loops");
    if (hit) return hit.id;
    if (!page.next) return undefined;
    cursor = page.next;
  }
  return undefined;
}

/** A new loop: the task is created paused under the domain's "Loops" initiative (made first when missing), then Prompt, cap and the enabled loop block are written, so it never runs without its prompt. */
export async function createLoopItem(api: Api, n: NewLoop): Promise<string> {
  const parent =
    (await findLoopsInitiative(api, n.domain)) ??
    (await api.work.create({ body: { kind: "initiative", domain: n.domain, title: "Loops", assignee: n.wolf, standing: true } })).item.id;
  const { repeat, whenBusy, ifOffline, dropAfterMinutes, durationMinutes } = n.settings;
  const madeId = (
    await api.work.create({
      body: {
        kind: "task",
        domain: n.domain,
        title: n.title,
        assignee: n.wolf,
        partOf: parent,
        loop: { repeat, whenBusy, ifOffline, enabled: false, ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}), lastRun: null },
      },
    })
  ).item.id;
  await patchWork(api, madeId, () => ({ section: { name: "Prompt", text: n.prompt } }));
  await patchWork(api, madeId, () => ({ schedule: { minutes: durationMinutes } }));
  await setLoopEnabled(api, madeId, true);
  return madeId;
}

export const mutations = {
  save: (api: Api): MutationDef<SaveLoopInput, void> => ({ mutationFn: (v) => saveLoopWrites(api, v), invalidate: refreshWithWork }),
  create: (api: Api): MutationDef<NewLoop, string> => ({ mutationFn: (v) => createLoopItem(api, v), invalidate: refreshWithWork }),
  setEnabled: (api: Api): MutationDef<{ id: string; enabled: boolean }, void> => ({
    mutationFn: (v) => setLoopEnabled(api, v.id, v.enabled),
    invalidate: refreshWithWork,
  }),
};

export const queries = {
  list: (api: Api): QueryDef<LoopsData> => ({
    queryKey: keys.list(),
    queryFn: async () => {
      const r = await api.work.listLoops({});
      return { timezone: r.timezone, items: r.items.map(mapLoop) };
    },
  }),
  runs: (api: Api, id: string, limit = 5): QueryDef<Run[]> => ({
    queryKey: keys.runs(id),
    queryFn: async () => (await api.work.listLoopRuns({ path: { id }, query: { limit } })).items.map(mapRun),
  }),
  /** Recent runs of several loops (the timeline filters them to today): one call per loop for now. */
  today: (api: Api, ids: readonly string[]): QueryDef<Record<string, Run[]>> => ({
    queryKey: keys.today([...ids].sort().join(",")),
    queryFn: async () =>
      Object.fromEntries(
        await Promise.all(ids.map(async (id) => [id, (await api.work.listLoopRuns({ path: { id }, query: { limit: 30 } })).items.map(mapRun)] as const)),
      ),
  }),
};

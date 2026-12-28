// Loops' service: the loop list (GET /v1/loops), one loop's runs, today's runs of several loops, and the writes through the Work API.
import { fenceMap } from "@wolfpack/kb-core/section-edit";
import { promptSection } from "@wolfpack/kb-core/work";
import type { CreateWorkRequest } from "@wolfpack/protocol";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { mapLoop, mapRun, sameModel, type CreateStep, type LoopItem, type LoopSettings, type Run } from "./model";

export const keys = {
  list: (): QueryKey => ["loops", "list"],
  runs: (id: string): QueryKey => ["loops", "runs", id],
  today: (ids: string): QueryKey => ["loops", "today", ids],
  initiative: (domain: string): QueryKey => ["loops", "initiative", domain],
};

export interface DraftRequest {
  domain: string;
  wolf: string;
  description: string;
}
export interface LoopDraft {
  title: string;
  prompt: string;
  settings: LoopSettings;
}

/** POST /v1/loops/draft: the wolf's suggestion (nothing is saved), shaped for the wizard. */
export async function draftLoop(api: Api, req: DraftRequest): Promise<LoopDraft> {
  const r = await api.work.postLoopDraft({ body: req });
  return {
    title: r.title,
    prompt: r.prompt,
    settings: {
      repeat: r.repeat,
      whenBusy: r.whenBusy,
      ifOffline: r.ifOffline,
      durationMinutes: r.durationMinutes,
      ...(r.dropAfterMinutes !== undefined ? { dropAfterMinutes: r.dropAfterMinutes } : {}),
    },
  };
}

/** POST /v1/work/:id/loop/run; works on a paused loop. A 409 is not a failure: the loop is already running. */
export async function runLoopNow(api: Api, id: string): Promise<{ alreadyRunning: boolean }> {
  try {
    await api.work.postLoopRunNow({ path: { id } });
    return { alreadyRunning: false };
  } catch (e) {
    if ((e as { status?: number } | null)?.status === 409) return { alreadyRunning: true };
    throw e;
  }
}

/** True when the run's thread answers 404 (it was deleted). Any other failure leaves the link in place. */
export async function isThreadRemoved(api: Api, threadId: string): Promise<boolean> {
  try {
    await api.threads.get({ path: { id: threadId }, query: { limit: 1 } });
    return false;
  } catch (e) {
    return (e as { status?: number } | null)?.status === 404;
  }
}

const refreshWithWork = (): QueryKey[] => [["loops"], ["work"]];

/** True when the hub has no loops route yet (GET /v1/loops answers 404). */
export function isLoopsNotServed(error: { status?: number; code?: string } | null | undefined): boolean {
  return error?.status === 404 || error?.code === "not_found";
}

/** The loops and the owner's time zone: every time on the page is shown in it. */
export interface LoopsData {
  timezone: string;
  items: LoopItem[];
}

export interface LoopWrite {
  /** `model` null or absent: the wolf's default. */
  loop: Pick<LoopSettings, "repeat" | "whenBusy" | "ifOffline" | "dropAfterMinutes" | "model">;
  durationMinutes: number;
}
export interface SaveLoopInput {
  id: string;
  write: LoopWrite;
  /** The new Prompt section text; sent when it differs from `prev.prompt` (or there is no `prev`). */
  prompt?: string;
  /** What the editor started from: only the parts that differ are written. Absent: write everything (making an item a loop). */
  prev?: { write: LoopWrite; prompt?: string };
  /** The `enabled` value to write when the item has no loop block yet (making it a loop). An item that is already a loop keeps its own. */
  enabled?: boolean;
}
export interface NewLoop {
  title: string;
  domain: string;
  wolf: string;
  prompt: string;
  settings: LoopSettings;
  /** The domain's Loops initiative (from `ensureLoopsInitiative`); not needed when resuming. */
  parent?: string;
  /** Finish a create whose later step failed: no second create, only the steps from `from` on. */
  resume?: { id: string; from: CreateStep };
}
/** The item exists; `failed` names the step that did not go through (the rest were not tried). */
export interface CreateResult {
  id: string;
  failed?: { step: CreateStep; message: string };
}

type LoopBlock = NonNullable<CreateWorkRequest["loop"]>;
type PatchBody = Parameters<Api["work"]["update"]>[0]["body"];

/** One single-field PATCH: reads the item (etag, current state), builds the body, writes with If-Match; a 412 is read again and retried once. The hub's refusal (403 owner-only, 400/422) rejects with its own message. */
async function patchWork(api: Api, id: string, build: (item: Record<string, unknown>) => PatchBody | null): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const got = await api.work.get({ path: { id } });
    if (!got.etag) throw new Error("The item has no etag to write against.");
    const body = build({ ...(got.item as Record<string, unknown>), body: (got as { body?: unknown }).body });
    if (!body) return;
    try {
      await api.work.update({ path: { id }, body }, { ifMatch: got.etag });
      return;
    } catch (e) {
      if ((e as { code?: string } | null)?.code === "precondition_failed") {
        if (attempt === 0) continue;
        throw new Error("Someone else changed this loop; reload and try again");
      }
      throw e;
    }
  }
}

const sameLoop = (a: LoopWrite["loop"], b: LoopWrite["loop"]): boolean =>
  a.repeat === b.repeat && a.whenBusy === b.whenBusy && a.ifOffline === b.ifOffline && a.dropAfterMinutes === b.dropAfterMinutes && sameModel(a.model, b.model);

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "the hub refused it");
/** Names the failed step; a lost write race already carries its own plain sentence. */
async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const m = messageOf(e);
    throw new Error(/^Someone else /.test(m) ? m : `${label} failed: ${m}`);
  }
}

/** A new Prompt section under an unclosed fence would be read as code, so every retry would add another. */
function assertPromptCanBeAdded(body: string): void {
  if (!promptSection(body) && fenceMap(body.replace(/\r\n?/g, "\n").split("\n")).unclosed) {
    throw new Error("The item's text has an open ``` block. Close it first, then try again.");
  }
}

/** Save = up to three sequential PATCHes, each with a fresh etag: the Prompt section, the cap (schedule minutes), then the loop block, so an enabled loop never exists without its prompt. Unchanged parts are not sent. A failure names its step. */
export async function saveLoopWrites(api: Api, v: SaveLoopInput): Promise<void> {
  const { id, write, prev } = v;
  if (v.prompt !== undefined && v.prompt !== prev?.prompt) {
    const text = v.prompt;
    await step("Saving the prompt", () =>
      patchWork(api, id, (item) => {
        const body = String(item.body ?? "");
        // Making a loop (no `prev`): a prompt added since the page loaded is not ours to replace.
        const current = prev ? "" : promptSection(body);
        if (current) {
          if (current === text.replace(/\r\n?/g, "\n").trim()) return null;
          throw new Error("Someone else added a prompt to this item, so yours was not saved. Check the item's prompt, then make the loop again.");
        }
        assertPromptCanBeAdded(body);
        return { section: { name: "Prompt", text } };
      }),
    );
  }
  if (!prev || prev.write.durationMinutes !== write.durationMinutes) {
    await step("Saving the time cap", () => patchWork(api, id, () => ({ schedule: { minutes: write.durationMinutes } })));
  }
  if (!prev || !sameLoop(prev.write.loop, write.loop)) {
    await step("Saving the loop settings", () =>
      patchWork(api, id, (item) => {
        const cur = (item as { loop?: { enabled?: boolean; lastRun?: LoopBlock["lastRun"] } }).loop;
        const enabled = cur ? cur.enabled : v.enabled;
        if (enabled === undefined) throw new Error("This item is not a loop yet, and no starting state was given.");
        const { repeat, whenBusy, ifOffline, dropAfterMinutes, model } = write.loop;
        // Left out, the hub keeps the pick: sent only when the owner changed it, null to go back to the default.
        const modelChanged = prev ? !sameModel(prev.write.loop.model, model) : !!model;
        return {
          loop: {
            repeat,
            whenBusy,
            ifOffline,
            enabled,
            ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}),
            ...(modelChanged ? { model: model ?? null } : {}),
            lastRun: cur?.lastRun ?? null,
          },
        };
      }),
    );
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
type Found = { id: string; created?: string | undefined };
const oldest = (hits: Found[]): string | undefined =>
  hits.sort((a, b) => (a.created ?? "~").localeCompare(b.created ?? "~") || a.id.localeCompare(b.id))[0]?.id;

/** The hub list requires a domain and has no title filter, so the domain's list is paged. Reaching the page cap is an error, never "not found". */
async function pageForInitiative(api: Api, domain: string): Promise<string | undefined> {
  const hits: Found[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await api.work.list({ query: { workspace: domain, fields: "summary", limit: PAGE, ...(cursor ? { cursor } : {}) } });
    for (const i of page.items) if (i.domain === domain && i.kind === "initiative" && i.title === "Loops") hits.push({ id: i.id, created: i.created });
    if (!page.next) return oldest(hits);
    cursor = page.next;
  }
  throw new Error("Could not look up the Loops initiative: there are too many work items to search.");
}

/** The id of the domain's standing initiative titled exactly "Loops". With a loop of the domain at hand (`hintLoopId`) it reads that loop's `partOf` (two GETs); otherwise it pages the list. */
export async function findLoopsInitiative(api: Api, domain: string, hintLoopId?: string): Promise<string | undefined> {
  if (hintLoopId) {
    const parent = (await api.work.get({ path: { id: hintLoopId } })).item.partOf;
    if (parent) {
      const p = (await api.work.get({ path: { id: parent } })).item;
      if (p.kind === "initiative" && p.title === "Loops" && p.domain === domain) return parent;
    }
  }
  return pageForInitiative(api, domain);
}

/** The domain's Loops initiative, made when missing; after making it the list is read once more and, if a second one appeared meanwhile, the oldest wins. */
export async function ensureLoopsInitiative(api: Api, domain: string, wolf: string, hintLoopId?: string): Promise<string> {
  const found = await findLoopsInitiative(api, domain, hintLoopId);
  if (found) return found;
  const made = (await api.work.create({ body: { kind: "initiative", domain, title: "Loops", assignee: wolf, standing: true } })).item.id;
  return (await pageForInitiative(api, domain)) ?? made;
}

/** Cached per domain for the session: the lookup runs once, and the cache answers the next create. */
export function loopsInitiative(api: Api, qc: QueryClient, domain: string, wolf: string, hintLoopId?: string): Promise<string> {
  return qc.fetchQuery({ queryKey: keys.initiative(domain), staleTime: Infinity, queryFn: () => ensureLoopsInitiative(api, domain, wolf, hintLoopId) });
}

const CREATE_STEPS: CreateStep[] = ["prompt", "cap", "enable"];

/** A new loop: the task is created paused under the domain's "Loops" initiative (`n.parent`), then Prompt, cap and the enabled loop block are written, so it never runs without its prompt.
 * Once the item exists a failing step does not throw: it returns the id and the failed step, and `n.resume` finishes from that step without creating again. */
export async function createLoopItem(api: Api, n: NewLoop): Promise<CreateResult> {
  const { repeat, whenBusy, ifOffline, dropAfterMinutes, durationMinutes, model } = n.settings;
  let id: string;
  if (n.resume) id = n.resume.id;
  else {
    if (!n.parent) throw new Error("A new loop needs its Loops initiative.");
    id = (
      await api.work.create({
        body: {
          kind: "task",
          domain: n.domain,
          title: n.title,
          assignee: n.wolf,
          partOf: n.parent,
          loop: {
            repeat,
            whenBusy,
            ifOffline,
            enabled: false,
            ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}),
            ...(model ? { model } : {}),
            lastRun: null,
          },
        },
      })
    ).item.id;
  }
  const run: Record<CreateStep, () => Promise<void>> = {
    prompt: () => patchWork(api, id, () => ({ section: { name: "Prompt", text: n.prompt } })),
    cap: () => patchWork(api, id, () => ({ schedule: { minutes: durationMinutes } })),
    enable: () => setLoopEnabled(api, id, true),
  };
  for (const st of CREATE_STEPS.slice(CREATE_STEPS.indexOf(n.resume?.from ?? "prompt"))) {
    try {
      await run[st]();
    } catch (e) {
      return { id, failed: { step: st, message: messageOf(e) } };
    }
  }
  return { id };
}

export const mutations = {
  runNow: (api: Api): MutationDef<string, { alreadyRunning: boolean }> => ({
    mutationFn: (id) => runLoopNow(api, id),
    invalidate: (id) => [keys.list(), keys.runs(id), ["loops", "today"]],
  }),
  save: (api: Api): MutationDef<SaveLoopInput, void> => ({
    mutationFn: (v) => saveLoopWrites(api, v),
    invalidate: refreshWithWork,
    // A half-done "Make it a loop" (no `prev`) must show what went through. Not the editor: a refetch would move its `prev` under unchanged fields, and a retry would write them over the newer values.
    invalidateOnError: (v) => (v.prev ? [] : refreshWithWork()),
  }),
  create: (api: Api, qc: QueryClient): MutationDef<NewLoop, CreateResult> => ({
    mutationFn: async (v) => {
      if (v.resume) return createLoopItem(api, v);
      const known = qc.getQueryData<LoopsData>(keys.list())?.items.find((l) => l.domain === v.domain);
      return createLoopItem(api, { ...v, parent: await loopsInitiative(api, qc, v.domain, v.wolf, known?.id) });
    },
    invalidate: refreshWithWork,
  }),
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
  /** Recent runs of several loops (the timeline filters them to today): one call per loop, four at a time.
   * TODO(work-wolfpack-lVj6HLW): one hub endpoint for today's runs replaces these per-loop calls. */
  today: (api: Api, ids: readonly string[]): QueryDef<Record<string, Run[]>> => ({
    queryKey: keys.today([...ids].sort().join(",")),
    queryFn: async () => {
      const out: Record<string, Run[]> = {};
      for (let i = 0; i < ids.length; i += 4) {
        await Promise.all(
          ids.slice(i, i + 4).map(async (id) => {
            out[id] = (await api.work.listLoopRuns({ path: { id }, query: { limit: 30 } })).items.map(mapRun);
          }),
        );
      }
      return out;
    },
  }),
};

// Settings' service (decision 0105): the hub's model catalog and settings, a wolf's models and prompts, and the `console.settings` pref, with the writes
// of the Settings page. Nothing here reads the route or the runtime: the api or the prefs client comes in as a parameter. The console pref is read and
// written whole by ./api (one write at a time across the whole page, see there); here it is only a query and two mutations. The model catalog and the wolf
// names keep a device copy for offline reading; the hub config, prompts, a wolf's settings and the console pref never do.
import type { QueryKey } from "@tanstack/react-query";
import { V1ClientError, type BrowserClient } from "@wolfpack/client/browser";
import { isTypedOnlySkill, parseSkillFrontmatter } from "@wolfpack/protocol";
import { setTypeSupported, typeSupported } from "../../shared/events/capabilities";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Answer, Api } from "../../shared/sdk";
import { readConsoleSettings, saveAppearance, saveSettingsKey } from "./api";
import type { ConsoleSettings } from "./model/console-settings";

type Prefs = BrowserClient["prefs"];
export type HubSettings = { settings: Answer<Api["settings"]["get"]> | null };
export type WolfEntry = Answer<Api["wolves"]["get"]>;
export type WolfTiers = Answer<Api["wolves"]["settingsView"]>;
export type SystemMaps = Answer<Api["wolves"]["systemMaps"]>;
export type PromptList = Answer<Api["wolves"]["listPrompts"]>;

export const keys = {
  all: ["settings"] as const,
  hub: (): QueryKey => ["settings", "hub"],
  console: (): QueryKey => ["settings", "console"],
  wolves: (): QueryKey => ["settings", "wolves"],
  wolf: (name: string): QueryKey => ["settings", "wolf", name],
  tiers: (name: string): QueryKey => ["settings", "tiers", name],
  maps: (name: string): QueryKey => ["settings", "system-maps", name],
  prompts: (name: string): QueryKey => ["settings", "prompts", name],
};

/** Runs the read; a refusal for a caller who is not the owner is an answer ("nothing to show"), not an error. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "forbidden") return null;
    throw e;
  }
}

export const queries = {
  /** The hub's version, minimum client and config (secrets as set / not set). `settings: null`: the caller is not the owner. */
  hub: (api: Api): QueryDef<HubSettings> => ({
    queryKey: keys.hub(),
    queryFn: async ({ signal }) => ({ settings: await orNull(() => api.settings.get(undefined, { signal })) }),
  }),
  /** The saved `console.settings` object. Read fresh; not kept on the device. */
  console: (prefs: Prefs): QueryDef<ConsoleSettings> => ({ queryKey: keys.console(), queryFn: () => readConsoleSettings(prefs) }),
  /** The wolves' names. `wolves: null`: the caller is not the owner. */
  wolves: (api: Api): QueryDef<{ wolves: string[] | null }> => ({
    queryKey: keys.wolves(),
    queryFn: async ({ signal }) => {
      const page = await orNull(() => api.wolves.list(undefined, { signal }));
      return { wolves: page ? page.items.map((w) => String((w as { name?: unknown }).name ?? "")).filter(Boolean) : null };
    },
    meta: { persist: true },
  }),
  wolf: (api: Api, name: string): QueryDef<WolfEntry> => ({
    queryKey: keys.wolf(name),
    queryFn: ({ signal }) => api.wolves.get({ path: { name } }, { signal }),
  }),
  tiers: (api: Api, name: string): QueryDef<WolfTiers> => ({
    queryKey: keys.tiers(name),
    queryFn: ({ signal }) => api.wolves.settingsView({ path: { name } }, { signal }),
  }),
  maps: (api: Api, name: string): QueryDef<SystemMaps> => ({
    queryKey: keys.maps(name),
    queryFn: ({ signal }) => api.wolves.systemMaps({ path: { name } }, { signal }),
  }),
  prompts: (api: Api, name: string): QueryDef<PromptList> => ({
    queryKey: keys.prompts(name),
    queryFn: ({ signal }) => api.wolves.listPrompts({ path: { name } }, { signal }),
  }),
};

const STALE = ["precondition_failed", "conflict"];

export const mutations = {
  /** Sets one key of `console.settings` (read, merged, written). Resolves with the saved object. */
  saveSetting: (prefs: Prefs): MutationDef<{ key: string; value: unknown }, ConsoleSettings> => ({
    mutationFn: (v) => saveSettingsKey(prefs, v.key, v.value),
    invalidate: () => [keys.console()],
  }),
  /** Changes some fields of the appearance record; a null value unsets that field. Resolves with the saved object. */
  saveAppearance: (prefs: Prefs): MutationDef<{ patch: Record<string, unknown> }, ConsoleSettings> => ({
    mutationFn: (v) => saveAppearance(prefs, v.patch),
    invalidate: () => [keys.console()],
  }),
  /** Saves a prompt with the etag the list loaded (If-Match). */
  savePrompt: (api: Api): MutationDef<{ name: string; id: string; text: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.putPrompts({ path: { name: v.name, id: v.id }, body: { text: v.text } }, { ifMatch: v.etag }),
    invalidate: (v) => [keys.prompts(v.name)],
    invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.prompts(v.name)] : []),
  }),
  resetPrompt: (api: Api): MutationDef<{ name: string; id: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.resetPrompt({ path: { name: v.name, id: v.id } }, { ifMatch: v.etag }),
    invalidate: (v) => [keys.prompts(v.name)],
    invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.prompts(v.name)] : []),
  }),
  /** Changes a wolf's models, with the etag the wolf loaded. */
  updateWolf: (api: Api): MutationDef<{ name: string; body: Record<string, unknown>; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.update({ path: { name: v.name }, body: v.body }, { ifMatch: v.etag }),
    invalidate: (v) => [keys.wolf(v.name)],
    invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.wolf(v.name)] : []),
  }),
};

// --- Settings > Skills: one shape over a wolf's own skills (etags) and the pack-wide store (revisions). `scope` "" is pack-wide, else a wolf's name.

export interface SkillRow {
  id: string;
  name: string;
  description: string;
  source: "wolf" | "pack";
  overridden?: boolean;
  /** wolfd never loads it (only the chat field's "/" list reads this). */
  notLoaded?: boolean;
  readOnly?: boolean;
  /** Left out of the wolf's prompt. An older wolfd does not say. */
  typedOnly?: boolean;
}

/** A wolf's skill is versioned by its etag, a pack skill by its revision. */
export type SkillVersion = string | number;

export interface SkillDoc {
  id: string;
  text: string;
  version: SkillVersion;
  readOnly?: boolean;
}

const skillKeys = {
  lists: ["settings", "skills"] as const,
  docs: ["settings", "skill"] as const,
  list: (scope: string): QueryKey => ["settings", "skills", scope],
  doc: (scope: string, id: string): QueryKey => ["settings", "skill", scope, id],
};

const EVENT = "pack.skills-changed";

/** A wolf's page reads no pack route, so it asks for the pack list once, in the background, to learn whether the hub has pack skills. */
function probeSupport(api: Api): void {
  if (typeSupported(EVENT) || probing.has(api)) return;
  probing.add(api);
  void api.pack
    .skillsList({ query: {} })
    .then(
      () => setTypeSupported(EVENT, true),
      () => {}, // an older or unreachable hub: the type stays unasked
    )
    .finally(() => probing.delete(api));
}
/** The apps with a probe on its way: the list and the open skill start together and share it. */
const probing = new WeakSet<Api>();

export const skillQueries = {
  list: (api: Api, scope: string): QueryDef<SkillRow[]> => ({
    queryKey: skillKeys.list(scope),
    queryFn: async ({ signal }) => {
      if (scope) {
        probeSupport(api);
        return (await api.wolves.listSkills({ path: { name: scope } }, { signal })).skills;
      }
      try {
        const res = await api.pack.skillsList({ query: { text: "1" } }, { signal });
        // Only a hub with the route knows the event; asking an older one for it would fail the whole event stream.
        setTypeSupported(EVENT, true);
        return res.skills.map((d) => {
          const fm = parseSkillFrontmatter(d.text ?? "");
          return { id: d.name, name: fm.name || d.name, description: fm.description ?? "", source: "pack" as const, typedOnly: isTypedOnlySkill(d.text ?? "") };
        });
      } catch (e) {
        if ((e as { status?: number }).status === 404) setTypeSupported(EVENT, false);
        throw e;
      }
    },
  }),
  doc: (api: Api, scope: string, id: string): QueryDef<SkillDoc> => ({
    queryKey: skillKeys.doc(scope, id),
    queryFn: async ({ signal }) => {
      if (scope) {
        probeSupport(api);
        const s = await api.wolves.getSkill({ path: { name: scope, id } }, { signal });
        return { id, text: s.text, version: s.etag, ...(s.readOnly ? { readOnly: true } : {}) };
      }
      const d = await api.pack.skillsGet({ path: { id } }, { signal });
      setTypeSupported(EVENT, true);
      // The hub answers 200 for a deleted skill (an empty tombstone); to the page it is gone.
      if (d.deleted) throw new V1ClientError("not_found", `no pack skill "${id}"`, undefined, undefined, 404);
      return { id, text: d.text, version: d.revision };
    },
  }),
};

export interface PutSkill {
  scope: string;
  id: string;
  text: string;
  /** The version the edit started from; null creates. */
  base: SkillVersion | null;
}

/** The request may have reached the wolf or the hub and been carried out: a timeout, a lost connection, an unreadable or failed answer. */
export function mayHaveWritten(e: { status?: number; code?: string }): boolean {
  // Refused before anything was sent to the machine that writes.
  if (e.code === "invalid_local" || e.code === "unavailable") return false;
  // machine_offline also means the link dropped mid-write, so it may have gone through.
  return e.code === "machine_offline" || e.code === "machine_timeout" || e.code === "timeout" || e.code === "bad_response" || !e.status || e.status >= 500;
}

/** A refused write (changed, or gone) means the copy on screen is out of date, and an unanswered one may have gone through: read again. */
const reread = (v: { scope: string; id: string }, e: { status?: number; code?: string }): readonly QueryKey[] =>
  e.code === "conflict" || e.code === "precondition_failed" || e.status === 404 || mayHaveWritten(e) ? [skillKeys.lists, skillKeys.doc(v.scope, v.id)] : [];

export const skillMutations = {
  /** Resolves with the new version. A create of an existing id and an edit of a changed skill are refused, never overwritten. */
  put: (api: Api): MutationDef<PutSkill, SkillVersion> => ({
    mutationFn: async ({ scope, id, text, base }) => {
      if (!scope) return (await api.pack.skillsPut({ path: { id }, body: { text, basedOnRevision: Number(base ?? 0) } })).revision;
      const res = await api.wolves.putSkill({ path: { name: scope, id }, body: { text } }, base === null ? { ifNoneMatch: "*" } : { ifMatch: String(base) });
      return res.etag;
    },
    invalidate: (v) => [skillKeys.lists, skillKeys.doc(v.scope, v.id)],
    invalidateOnError: reread,
  }),
  remove: (api: Api): MutationDef<{ scope: string; id: string; base: SkillVersion }, unknown> => ({
    mutationFn: ({ scope, id, base }) =>
      scope
        ? api.wolves.deleteSkill({ path: { name: scope, id } }, { ifMatch: String(base) })
        : api.pack.skillsDelete({ path: { id }, query: { basedOnRevision: Number(base) } }),
    // The open skill too, so that going back to it does not show the copy from before the delete.
    invalidate: (v) => [skillKeys.lists, skillKeys.doc(v.scope, v.id)],
    invalidateOnError: reread,
  }),
};

/** A pack skill change re-reads the lists (a wolf's list includes pack skills) and the open skill. */
export const settingsEvents: ServiceEvents = {
  topics: { "pack.skills": { keys: () => [skillKeys.lists, skillKeys.docs] } },
};

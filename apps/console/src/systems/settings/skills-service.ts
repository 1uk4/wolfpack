// Settings > Skills data: one shape over a wolf's own skills (etags) and the pack-wide store (revisions). `scope` "" is pack-wide, else a wolf's name.
import type { QueryKey } from "@tanstack/react-query";
import { parseSkillFrontmatter } from "@wolfpack/protocol";
import { setTypeSupported, typeSupported } from "../../shared/events/capabilities";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";

export interface SkillRow {
  id: string;
  name: string;
  description: string;
  source: "wolf" | "pack";
  overridden?: boolean;
  readOnly?: boolean;
}

/** A wolf's skill is versioned by its etag, a pack skill by its revision. */
export type SkillVersion = string | number;

export interface SkillDoc {
  id: string;
  text: string;
  version: SkillVersion;
  readOnly?: boolean;
}

const keys = {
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
    queryKey: keys.list(scope),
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
          return { id: d.name, name: fm.name || d.name, description: fm.description ?? "", source: "pack" as const };
        });
      } catch (e) {
        if ((e as { status?: number }).status === 404) setTypeSupported(EVENT, false);
        throw e;
      }
    },
  }),
  doc: (api: Api, scope: string, id: string): QueryDef<SkillDoc> => ({
    queryKey: keys.doc(scope, id),
    queryFn: async ({ signal }) => {
      if (scope) {
        probeSupport(api);
        const s = await api.wolves.getSkill({ path: { name: scope, id } }, { signal });
        return { id, text: s.text, version: s.etag, ...(s.readOnly ? { readOnly: true } : {}) };
      }
      const d = await api.pack.skillsGet({ path: { id } }, { signal });
      setTypeSupported(EVENT, true);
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

const changed = (): readonly QueryKey[] => [keys.lists];

/** The request may have reached the wolf or the hub and been carried out: a timeout, a lost connection, an unreadable or failed answer. */
export function mayHaveWritten(e: { status?: number; code?: string }): boolean {
  // Refused before anything was sent to the machine that writes.
  if (e.code === "invalid_local" || e.code === "unavailable") return false;
  // machine_offline also means the link dropped mid-write, so it may have gone through.
  return e.code === "machine_offline" || e.code === "machine_timeout" || e.code === "timeout" || e.code === "bad_response" || !e.status || e.status >= 500;
}

/** A refused write means the copy on screen is out of date, and an unanswered one may have gone through: read again. */
const reread = (v: { scope: string; id: string }, e: { status?: number; code?: string }): readonly QueryKey[] =>
  e.code === "conflict" || e.code === "precondition_failed" || mayHaveWritten(e) ? [keys.lists, keys.doc(v.scope, v.id)] : [];

export const skillMutations = {
  /** Resolves with the new version. A create of an existing id and an edit of a changed skill are refused, never overwritten. */
  put: (api: Api): MutationDef<PutSkill, SkillVersion> => ({
    mutationFn: async ({ scope, id, text, base }) => {
      if (!scope) return (await api.pack.skillsPut({ path: { id }, body: { text, basedOnRevision: Number(base ?? 0) } })).revision;
      const res = await api.wolves.putSkill({ path: { name: scope, id }, body: { text } }, base === null ? { ifNoneMatch: "*" } : { ifMatch: String(base) });
      return res.etag;
    },
    invalidate: (v) => [keys.lists, keys.doc(v.scope, v.id)],
    invalidateOnError: reread,
  }),
  remove: (api: Api): MutationDef<{ scope: string; id: string; base: SkillVersion }, unknown> => ({
    mutationFn: ({ scope, id, base }) =>
      scope
        ? api.wolves.deleteSkill({ path: { name: scope, id } }, { ifMatch: String(base) })
        : api.pack.skillsDelete({ path: { id }, query: { basedOnRevision: Number(base) } }),
    invalidate: changed,
    invalidateOnError: reread,
  }),
};

/** A pack skill change re-reads the lists (a wolf's list includes pack skills) and the open skill. */
export const settingsEvents: ServiceEvents = {
  topics: { "pack.skills": { keys: () => [keys.lists, keys.docs] } },
};

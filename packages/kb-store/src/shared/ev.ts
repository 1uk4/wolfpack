/**
 * Event factories — build well-formed ledger events with id + timestamp filled.
 */
import type { KbEvent, EntryAction, DecisionSummary } from "@wolfpack/kb-core/schemas/events";
import { eventId, isoNow } from "./ids.js";

const stamp = () => ({ id: eventId(), at: isoNow() });

export const ev = {
  contribution: (f: {
    from: string;
    denTopicId: string;
    hash: string;
    prevHash: string | null;
    domainHint: string;
  }): KbEvent => ({ t: "contribution", ...stamp(), ...f }),

  /** One per contribution outcome; replaces the never-used routed / rejected helpers (their schemas stay so old ledgers parse). */
  decision: (f: {
    from: string;
    denTopicId: string;
    hash: string;
  } & DecisionSummary): KbEvent => ({ t: "decision", ...stamp(), ...f }),

  entryWritten: (
    entryId: string,
    canonicalId: string,
    action: EntryAction,
    runId?: string
  ): KbEvent => ({ t: "entry_written", ...stamp(), entryId, canonicalId, action, ...(runId ? { runId } : {}) }),

  entryRetired: (entryId: string, reason?: string, survivors?: string[], runId?: string): KbEvent => ({
    t: "entry_retired",
    ...stamp(),
    entryId,
    ...(reason ? { reason } : {}),
    ...(survivors ? { survivors } : {}),
    ...(runId ? { runId } : {}),
  }),

  /** The audit line of an owner management action (retire, move, delete, restore). */
  entryManaged: (f: { action: "retire" | "move" | "delete" | "restore"; entryId: string; domain: string; actor: string; reason: string; revision?: string; to?: string; from?: string }): KbEvent => ({ t: "entry_managed", ...stamp(), ...f }),

  aliased: (
    wolf: string,
    denTopicId: string,
    canonicalId: string,
    hash: string,
    claim?: { bodyHash: string; bodyShapeHash: string }
  ): KbEvent => ({ t: "aliased", ...stamp(), wolf, denTopicId, canonicalId, hash, ...(claim ?? {}) }),

  clustered: (
    contribution: string,
    clusterId: string,
    seeded: boolean
  ): KbEvent => ({ t: "clustered", ...stamp(), contribution, clusterId, seeded }),

  crystallized: (f: {
    clusterId: string;
    canonicalId: string;
    domain: string;
    subcategory: string;
  }): KbEvent => ({ t: "crystallized", ...stamp(), ...f }),

  subscribed: (wolf: string, canonicalId: string): KbEvent => ({
    t: "subscribed",
    ...stamp(),
    wolf,
    canonicalId,
  }),


  sectionCreated: (f: {
    sectionId: string;
    domain: string;
    parent: string | null;
    label: string;
  }): KbEvent => ({ t: "section_created", ...stamp(), ...f }),

  sectionSplit: (sectionId: string, parentId: string, childIds: string[]): KbEvent => ({
    t: "section_split",
    ...stamp(),
    sectionId,
    parentId,
    childIds,
  }),

  sectionRemoved: (sectionId: string, domain: string): KbEvent => ({ t: "section_removed", ...stamp(), sectionId, domain }),

  /** A rebuild replaced the domain's tree: folds as "drop every section of the domain, take this snapshot". */
  sectionsReplaced: (domain: string, sections: Array<Record<string, unknown>>): KbEvent => ({
    t: "sections_replaced",
    ...stamp(),
    domain,
    sections,
  }),

  entryPlaced: (f: {
    entryId: string;
    sectionId: string;
    basis: "routed" | "curator-pinned" | "crystallized" | "declared";
    fit: number;
  }): KbEvent => ({ t: "entry_placed", ...stamp(), ...f }),

  sectionCrystallized: (f: {
    sectionId: string;
    parentId: string;
    entryIds: string[];
    cohesion: number;
  }): KbEvent => ({ t: "section_crystallized", ...stamp(), ...f }),
};

import { z } from "zod";

export const WorkChildSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  stage: z.string(),
  dependsOn: z.array(z.string()),
  /** Only present when true: hidden from boards, Record closed. A flag, not a stage. */
  archived: z.boolean().optional(),
});
export type WorkChild = z.infer<typeof WorkChildSchema>;

/**
 * `GET /v1/wolves/:name/work/:id/record`: a work item's page data through the wolf's Work API client.
 * `plan` is the working document without its `## Record` section and the generated `## Log`; `record` is the
 * Record section's text (heading stripped), "" when the item has none.
 */
export const WorkRecordResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  stage: z.string(),
  domain: z.string().optional(),
  partOf: z.string().nullable().optional(),
  dependsOn: z.array(z.string()).optional(),
  /** A holding container (a domain's Inbox). Only present when true. */
  container: z.boolean().optional(),
  /** Only present when true: archived (a flag, not a stage). */
  archived: z.boolean().optional(),
  /** The item's `successCriteria` frontmatter (the done-condition; may hold markdown bullets). Omitted when it has none. */
  successCriteria: z.string().optional(),
  plan: z.string(),
  record: z.string(),
  /** The item's revision as a string; send it back as `If-Match` on a PATCH to refuse the write when the item changed since. */
  etag: z.string().optional(),
  /** Per-item revision counter, bumped on every write to the item (Record appends included). `etag` is this value as a string. */
  revision: z.number().int().optional(),
  /** The newest ledger entries ("**when** — what", oldest first, at most 10). Omitted when the item has none. */
  log: z.array(z.string()).optional(),
  /** The item's `updated` date as the Work API reports it (YYYY-MM-DD). */
  updated: z.string().optional(),
  /** Features only: the items directly under it. Omitted when the Work API could not list them (best effort). */
  children: z.array(WorkChildSchema).optional(),
  /** Set (true) when the feature has more children than the cap and `children` was cut. */
  childrenTruncated: z.boolean().optional(),
  /** Holding containers only: how many items sit under it (no list is sent). */
  childCount: z.number().int().optional(),
});
export type WorkRecordResponse = z.infer<typeof WorkRecordResponseSchema>;

/** One row of `GET /v1/wolves/:name/work`: the slice of a work item the console's Work view needs. */
export const WorkListItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  stage: z.string(),
  domain: z.string(),
  partOf: z.string().nullable().optional(),
  dependsOn: z.array(z.string()),
  assignee: z.string().optional(),
  /** YYYY-MM-DD. */
  created: z.string().optional(),
  /** YYYY-MM-DD of the last write. */
  updated: z.string().optional(),
  /** A standing initiative never completes. Only present when true. */
  standing: z.boolean().optional(),
  /** A holding container (a domain's Inbox). Only present when true. */
  container: z.boolean().optional(),
  /** The date it graduated; only present on graduated items. */
  graduated: z.string().optional(),
  /** Only present when true: archived but not necessarily graduated (a flag, not a stage). */
  archived: z.boolean().optional(),
});
export type WorkListItem = z.infer<typeof WorkListItemSchema>;

/**
 * `GET /v1/wolves/:name/work?domain=<d>[&graduated=true]`: the domain's work items through the wolf's Work API client.
 * Graduated and archived items are left out unless `graduated=true`.
 */
export const WorkListResponseSchema = z.object({ items: z.array(WorkListItemSchema), next: z.string().nullable().optional() });
export type WorkListResponse = z.infer<typeof WorkListResponseSchema>;

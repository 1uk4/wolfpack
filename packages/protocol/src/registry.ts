/** The hub registry shapes (hubd registry.ts, its seed and the registry.json import): hosts, wolves, domains and subscriptions. No route serves them: the pack routes (/v1/machines, /v1/wolves, /v1/workspaces) do. */
import { z } from "zod";

const Name = z.string().min(1).max(64);
const TierSchema = z.object({ model: z.string().min(1).optional(), thinking: z.string().min(1).optional() }).passthrough();

export const RegistryHostSchema = z.object({
  name: Name,
  address: z.string().optional(),
  notes: z.string().optional(),
});
export type RegistryHost = z.infer<typeof RegistryHostSchema>;

export const RegistryWolfStatusSchema = z.enum(["active", "retired"]);

export const RegistryWolfSchema = z.object({
  name: Name,
  host: z.string().optional(),
  domains: z.array(z.string().min(1)).default([]),
  tools: z.array(z.string().min(1)).default([]),
  workspace: z.string().optional(),
  tiers: z.object({ main: TierSchema.optional(), smart: TierSchema.optional(), fast: TierSchema.optional() }).passthrough().optional(),
  status: RegistryWolfStatusSchema.default("active"),
});
export type RegistryWolf = z.infer<typeof RegistryWolfSchema>;

export const RegistryDomainSchema = z.object({
  name: Name,
  label: z.string().optional(),
  description: z.string().optional(),
  color: z.string().optional(),
  /** YYYY-MM-DD */
  created: z.string().optional(),
});
export type RegistryDomain = z.infer<typeof RegistryDomainSchema>;

/** A subscription id is `<wolf>:<domain>`. */
export const RegistrySubscriptionSchema = z.object({ wolf: Name, domain: Name });
export type RegistrySubscription = z.infer<typeof RegistrySubscriptionSchema>;

/** A wolf, workspace or domain name inside an instance id: no ':' (the id separator), no control characters, bounded. */
export const INSTANCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const InstanceName = z.string().regex(INSTANCE_NAME_RE);
const NoControl = /^[^\u0000-\u001f\u007f]+$/;
const InstancePath = z.string().min(1).max(1024).regex(NoControl);
/** Opaque to the hub: `<repo-relative path>@<commit sha>`. */
const ManifestRef = z
  .string()
  .max(300)
  .regex(/^[\w./-]+@[0-9a-f]{7,64}$/);
/**
 * What a worker reports for one workspace checkout. `path` is the checkout (the `root` the console passes to /workspace/tree);
 * `workspace` is the checkout's name (its manifest `name`, else the folder name); `domain` is the KB domain it belongs to, when the wolf has one of that name.
 * Not strict on purpose: unknown keys (a spoofed `host`, `id`, `seenAt`) are dropped by parsing, and the hub stamps those from the link.
 */
export const ReportedInstanceSchema = z.object({
  workspace: InstanceName,
  wolf: InstanceName,
  path: InstancePath,
  manifestRef: ManifestRef.optional(),
  domain: InstanceName.optional(),
  /** Repos and plain folders inside the workspace (at most 2 levels deep). Absent from older workers. */
  repos: z
    .array(z.object({ name: z.string().min(1).max(200), rel: z.string().min(1).max(500), kind: z.enum(["git", "folder"]) }))
    .max(200)
    .optional(),
});
export type ReportedInstance = z.infer<typeof ReportedInstanceSchema>;
/** A stored row: `id` is `<host>:<wolf>:<workspace>`. */
export const RegistryInstanceSchema = ReportedInstanceSchema.extend({
  id: z.string().min(1).max(200),
  host: z.string().min(1).max(64),
  seenAt: z.string().datetime(),
});
export type RegistryInstance = z.infer<typeof RegistryInstanceSchema>;
/** The machine-local sidecar (`registry-instances.json`); deliberately not part of registry.json / RegistryFileSchema. */
export const RegistryInstancesFileSchema = z.object({ instances: z.array(RegistryInstanceSchema).default([]) });

export const RegistryFileSchema = z.object({
  version: z.literal(1),
  hosts: z.array(RegistryHostSchema).default([]),
  wolves: z.array(RegistryWolfSchema).default([]),
  domains: z.array(RegistryDomainSchema).default([]),
  subscriptions: z.array(RegistrySubscriptionSchema).default([]),
});
export type RegistryFile = z.infer<typeof RegistryFileSchema>;

// Update bodies: every field but the name is optional; the name comes from the path.
export const UpdateRegistryHostRequestSchema = RegistryHostSchema.omit({ name: true }).strict();
export const UpdateRegistryWolfRequestSchema = RegistryWolfSchema.omit({ name: true, status: true }).partial().strict();
export const UpdateRegistryDomainRequestSchema = RegistryDomainSchema.omit({ name: true }).strict();

export const RegistryHostsResponseSchema = z.object({ hosts: z.array(RegistryHostSchema) });
export const RegistryWolvesResponseSchema = z.object({ wolves: z.array(RegistryWolfSchema) });
export const RegistryDomainsResponseSchema = z.object({ domains: z.array(RegistryDomainSchema) });
export const RegistrySubscriptionsResponseSchema = z.object({ subscriptions: z.array(RegistrySubscriptionSchema) });
export const RegistryHostResponseSchema = z.object({ host: RegistryHostSchema });
export const RegistryWolfResponseSchema = z.object({ wolf: RegistryWolfSchema });
export const RegistryDomainResponseSchema = z.object({ domain: RegistryDomainSchema });
export const RegistrySubscriptionResponseSchema = z.object({ subscription: RegistrySubscriptionSchema });
/** Retire answers with the entry and the work items whose claims were released. */
export const RetireWolfResponseSchema = z.object({ wolf: RegistryWolfSchema, released: z.array(z.string()) });
export const RegistryDeleteResponseSchema = z.object({ deleted: z.string() });
/** GET /v1/registry/instances: each row with its host's link presence. */
export const RegistryInstancesResponseSchema = z.object({
  instances: z.array(
    RegistryInstanceSchema.extend({
      presence: z.enum(["online", "asleep", "offline"]),
      /** The host is not online and has not reported for ~10 minutes. */ stale: z.boolean().optional(),
    }),
  ),
});

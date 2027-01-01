/**
 * The pack files (docs/architecture/pack.md §1-2): `pack.yaml` (hub-owned, shared, no secrets) and `local.yaml`
 * (one machine). `wolf.yaml` is generated from the two (workerd). Schemas only: no filesystem here.
 *
 * Objects are strict: a misspelt key is an error, and later F5 tasks add keys explicitly. No secrets: `signing` holds the
 * PUBLIC key only, `keys` holds machine ids, and a recursive check rejects any key named like a secret (privateKey, secret,
 * apiKey, password, authToken-style token names, or a bare token; maxTokens is fine) anywhere in either file. Key references (`keyRef`, `keyRefs`) are allowed.
 */
import { WOLF_ROLES } from "@wolfpack/work";
import { z } from "zod";
import { BLOCKS_MAX, ServiceBlockSchema } from "../connections/connections.js";

export const PACK_VERSION = 1;

/** The same shape the KB's wolf id uses (lower-case letters, digits, hyphens). */
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const Name = z.string().min(1).max(64);
/** The reserved assignee for work the owner holds (a retired wolf's open items go here). No wolf may be named it; the work store accepts it as an assignee. */
export const OWNER_ASSIGNEE = "owner";
const WolfName = z.string().regex(NAME_RE, "must be a wolf id (lower-alnum, hyphens)");

/** The four wolf roles, defined once in @wolfpack/work next to the role-to-permission table. */
export const PACK_WOLF_ROLES = WOLF_ROLES;
export const PackRoleSchema = z.enum(PACK_WOLF_ROLES);
export type PackRole = z.infer<typeof PackRoleSchema>;

const SECRET_KEY = /private_?key|secret|api_?key|password|passwd|(access|auth|refresh|bearer|session|id|api)_?token|^token$/i;
const REFERENCE_KEYS = new Set(["keyRef", "keyRefs"]);

/** Paths whose child keys are user-chosen names (wolves, machines, ...), which are not checked as field names. */
const NAME_RECORDS = [["machines"], ["wolves"], ["workspaces"], ["plugins"], ["keys"], ["channels"], ["cwd"], ["ports"], ["keyRefs"], ["models", "providers"]];
const isNameRecord = (path: string[]): boolean =>
  NAME_RECORDS.some((p) => p.length === path.length && p.every((s, i) => s === path[i])) || (path.length === 3 && path[0] === "wolves" && path[2] === "roles");

/** The path of the first key named like a secret, or undefined. */
function findSecretKey(v: unknown, path: string[] = []): string[] | undefined {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const hit = findSecretKey(v[i], [...path, String(i)]);
      if (hit) return hit;
    }
    return undefined;
  }
  if (v === null || typeof v !== "object") return undefined;
  const names = isNameRecord(path);
  for (const [k, child] of Object.entries(v)) {
    if (!names && !REFERENCE_KEYS.has(k) && SECRET_KEY.test(k)) return [...path, k];
    const hit = findSecretKey(child, [...path, k]);
    if (hit) return hit;
  }
  return undefined;
}

export const PackBudgetSchema = z
  .object({
    mode: z.enum(["none", "soft", "hard"]).default("none"),
    perDay: z.number().positive().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.mode !== "none" && b.perDay === undefined) {
      ctx.addIssue({ code: "custom", path: ["perDay"], message: `budget mode "${b.mode}" needs perDay` });
    }
  });
export type PackBudget = z.infer<typeof PackBudgetSchema>;

/** Same openness as the registry tier schema (extra keys allowed), so a live registry.json still imports; the secret-key check still covers them. */
const ModelRef = z
  .object({ provider: z.string().min(1).optional(), model: z.string().min(1).optional(), thinking: z.string().min(1).optional() })
  .passthrough();

export const PackWolfSchema = z
  .object({
    machine: Name.optional(),
    status: z.enum(["active", "retired"]).default("active"),
    persona: z
      .object({ identity: z.string().min(1).optional(), color: z.string().min(1).optional() })
      .strict()
      .optional(),
    /** Per-tier model choice: main | smart | fast (plus deny globs). TODO(F12): give it a real shape; the secret check covers it meanwhile. */
    models: z.record(z.string(), z.unknown()).optional(),
    /** Per-tier overrides of the models file (model, thinking). */
    tiers: z.object({ main: ModelRef.optional(), smart: ModelRef.optional(), fast: ModelRef.optional() }).passthrough().optional(),
    tools: z.array(z.string().min(1)).optional(),
    budget: PackBudgetSchema.default({ mode: "none" }),
    /** workspace -> role: the ONLY thing that decides this wolf's access to a workspace (table: @wolfpack/work roles.ts, decision 0027). */
    roles: z.record(Name, PackRoleSchema).optional(),
    plugins: z.array(z.string().min(1)).default([]),
    runtime: z
      .object({
        tools: z.array(z.string().min(1)).optional(),
        /** Subagents running at once. SIGNED: the cap lives here. */
        subagents: z.number().int().min(1).optional(),
        /** TODO(F12): give it a real shape; the secret check covers it meanwhile. */
        memory: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PackWolf = z.infer<typeof PackWolfSchema>;

/** USD per million tokens, keyed `provider/model` or bare `model`. Same shape as @wolfpack/usage PriceTable (which cannot import protocol; a test pins the two together). */
const PriceRates = z.object({ input: z.number().min(0), output: z.number().min(0), cacheRead: z.number().min(0), cacheWrite: z.number().min(0) }).strict();
export const PackPriceTableSchema = z.object({ version: z.string().min(1), models: z.record(z.string(), PriceRates) }).strict();

export const PackMachineSchema = z
  .object({
    roles: z.array(z.string().min(1)).default([]),
    channel: z.enum(["stable", "main"]).default("stable"),
    address: z.string().optional(),
    notes: z.string().optional(),
    /** `hubSummaries`: post this machine's daily usage summaries to the hub (default on, ADR 0019). */
    usage: z
      .object({ hubSummaries: z.boolean().default(true) })
      .strict()
      .optional(),
  })
  .strict();

export const PackDeviceSchema = z.object({ id: Name, kind: z.string().min(1), label: z.string().optional() }).strict();

/** Provisional workspace metadata (imported from registry domains); F6 owns the real shape. */
export const PackWorkspaceSchema = z
  .object({ label: z.string().optional(), description: z.string().optional(), color: z.string().optional(), created: z.string().optional() })
  .strict();

/** True when Intl accepts `tz` as a time zone. */
export function isIanaTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const PackFileSchema = z
  .object({
    version: z.literal(PACK_VERSION),
    /** Bumped by the hub on every write. */
    revision: z.number().int().min(0),
    pack: z.object({ id: Name, name: z.string().min(1), owner: z.string().min(1) }).strict(),
    hub: z
      .object({ url: z.string().min(1) })
      .strict()
      .optional(),
    /** PUBLIC key only. The private key lives in hub key storage, never here. */
    signing: z
      .object({ alg: z.literal("ed25519"), publicKey: z.string().min(1), kid: z.string().min(1).optional() })
      .strict()
      .optional(),
    devices: z.array(PackDeviceSchema).default([]),
    machines: z.record(Name, PackMachineSchema).default({}),
    models: z.record(z.string(), z.unknown()).optional(),
    /** Where keys are held (machine ids), never the values. */
    keys: z.record(z.string(), z.object({ machines: z.array(z.string().min(1)).default([]) }).strict()).default({}),
    plugins: z.record(z.string(), z.object({ source: z.string().min(1) }).strict()).default({}),
    channels: z.record(z.string(), z.object({ enabled: z.boolean() }).strict()).default({}),
    workspaces: z.record(Name, PackWorkspaceSchema).optional(),
    /** The owner's IANA time zone (e.g. Europe/London): loop cron schedules are evaluated in it. Absent = the hub host zone. */
    timezone: z.string().min(1).refine(isIanaTimeZone, { message: "must be an IANA time zone name such as Europe/London" }).optional(),
    /** Pack-level usage settings. `prices`: the owner's price override (ADR 0017); entries replace the shipped table. */
    usage: z.object({ prices: PackPriceTableSchema.optional() }).strict().optional(),
    wolves: z.record(z.string(), PackWolfSchema).default({}),
    /** Services and tools no wolf may use, over any allow. */
    serviceBlocks: z.array(ServiceBlockSchema).max(BLOCKS_MAX).optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const secret = findSecretKey(p);
    if (secret)
      ctx.addIssue({
        code: "custom",
        path: secret,
        message: `"${secret[secret.length - 1]}" looks like a secret; pack.yaml holds no secrets (use a key reference)`,
      });
    for (const [name, w] of Object.entries(p.wolves)) {
      if (!NAME_RE.test(name)) ctx.addIssue({ code: "custom", path: ["wolves", name], message: "wolf name must be lower-alnum with hyphens" });
      if (name === OWNER_ASSIGNEE)
        ctx.addIssue({ code: "custom", path: ["wolves", name], message: `"${OWNER_ASSIGNEE}" is reserved (the owner's assignee); no wolf may use it` });
      if (w.machine !== undefined && !(w.machine in p.machines)) {
        ctx.addIssue({ code: "custom", path: ["wolves", name, "machine"], message: `unknown machine "${w.machine}"` });
      }
      w.plugins.forEach((id, i) => {
        if (!(id in p.plugins)) ctx.addIssue({ code: "custom", path: ["wolves", name, "plugins", i], message: `unknown plugin "${id}"` });
      });
    }
  });
export type PackFile = z.infer<typeof PackFileSchema>;

/** local.yaml: what only one machine knows. References to keys, never values. */
export const LocalFileSchema = z
  .object({
    version: z.literal(PACK_VERSION),
    machine: Name,
    /** Directory that relative paths (persona.identity, cwd) resolve against. */
    base: z.string().min(1).optional(),
    cwd: z.record(WolfName, z.string().min(1)).optional(),
    ports: z.record(WolfName, z.number().int().min(1).max(65535)).optional(),
    sandbox: z.union([z.boolean(), z.object({ root: z.string().min(1) }).strict()]).optional(),
    keyRefs: z.record(z.string(), z.string().min(1)).optional(),
  })
  .strict()
  .superRefine((l, ctx) => {
    const secret = findSecretKey(l);
    if (secret)
      ctx.addIssue({ code: "custom", path: secret, message: `"${secret[secret.length - 1]}" looks like a secret; local.yaml holds key references only` });
  });
export type LocalFile = z.infer<typeof LocalFileSchema>;

/**
 * Services with a key (work-wolfpack-28qdgue): the wire shapes shared by the hub, wolfd and the console. A key only ever travels
 * sealed to the wolf's own public key; no readable shape here has a field for one.
 */
import { z } from "zod";

export const CONNECTIONS_PER_WOLF_MAX = 50;
/** One catalogue (and one rule list) is bounded so a publish stays under the hub's 2 MiB body limit for real services. */
export const CATALOGUE_TOOLS_MAX = 1000;
export const TOOL_DESCRIPTION_MAX = 1000;
export const BLOCKS_MAX = 200;

const NO_CONTROL = /^[^\u0000-\u001f\u007f]+$/;

export const ConnectionIdSchema = z.string().regex(/^cn-[A-Za-z0-9-]{1,64}$/);
/** Chosen by the browser, because the seal is bound to it. wolfd never accepts one twice. */
export const ConnectionChangeIdSchema = z.string().regex(/^ch-[A-Za-z0-9-]{1,64}$/);
export const ConnectionKindSchema = z.enum(["posthog", "google", "other"]);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

const parsedUrl = (s: string): URL | undefined => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u : undefined;
  } catch {
    return undefined;
  }
};
/** The service's address as the owner gave it: http or https, no user info, no fragment. Which addresses may be reached is wolfd's decision. */
export const ServiceUrlSchema = z
  .string()
  .max(2048)
  .refine((s) => {
    const u = parsedUrl(s);
    return u !== undefined && u.username === "" && u.password === "" && u.hash === "";
  }, "must be an http or https address without user info or fragment");
/** Exactly what `new URL(url).origin` gives: scheme, host and any non-default port. */
export const ServiceOriginSchema = z
  .string()
  .max(300)
  .refine((s) => parsedUrl(s)?.origin === s, "must be an origin");
/** The request header that carries the key. `Authorization` (the default) is sent as `Bearer <key>`, any other header as the bare key. */
export const KeyHeaderSchema = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .refine((h) => !["host", "cookie", "content-length", "content-type", "connection", "transfer-encoding"].includes(h.toLowerCase()), "reserved header");

export const ConnectionStateSchema = z.enum(["waiting", "connected", "key_failed", "needs_sign_in", "off", "disconnecting"]);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

/** `private_network`: the address is on the wolf's own network and the owner has not approved that origin. */
export const ConnectionFailureReasonSchema = z.enum([
  "bad_seal",
  "replay",
  "rejected_key",
  "unreachable",
  "private_network",
  "address_refused",
  "not_a_service",
  "store_failed",
  "stale_sign_in",
  "sign_in_refused",
  "wrong_address",
  "wrong_permissions",
  "no_registration",
  "revoke_failed",
]);
export type ConnectionFailureReason = z.infer<typeof ConnectionFailureReasonSchema>;
const FailureShape = { reason: ConnectionFailureReasonSchema, message: z.string().max(400).optional() };
const PermissionNamesSchema = z
  .array(
    z
      .string()
      .max(200)
      .regex(/^[^\u0000-\u001f\u007f]*$/),
  )
  .max(50);
/** The permissions a refused sign-in asked for and got: names only. `granted` is absent when the service sent no list. */
export const PermissionsSchema = z.strictObject({ requested: PermissionNamesSchema, granted: PermissionNamesSchema.optional() });
export type Permissions = z.infer<typeof PermissionsSchema>;

export const ConnectionAuthSchema = z.enum(["key", "oauth"]);
export type ConnectionAuth = z.infer<typeof ConnectionAuthSchema>;

/** The address the owner opens to sign in: no user info or fragment. That http is used only on the approved private origin is checked by the hub. */
export const AuthorizeUrlSchema = z
  .string()
  .max(4096)
  .refine((s) => {
    const u = parsedUrl(s);
    return u !== undefined && u.username === "" && u.password === "" && u.hash === "";
  }, "must be an http or https address without user info or fragment");
/** What the wolf found for one sign-in attempt. */
export const SignInOfferSchema = z.strictObject({
  authorizeUrl: AuthorizeUrlSchema,
  issuer: ServiceUrlSchema,
  tokenOrigin: ServiceOriginSchema,
  expiresAt: z.string().datetime(),
});
export type SignInOffer = z.infer<typeof SignInOfferSchema>;
/** `privateOrigin` is the attempt's approval: the browser binds its seal to it. */
export const ConnectionSignInSchema = z.strictObject({
  ...SignInOfferSchema.shape,
  attemptId: ConnectionChangeIdSchema,
  privateOrigin: ServiceOriginSchema.optional(),
});
export type ConnectionSignIn = z.infer<typeof ConnectionSignInSchema>;

export const ConnectionSchema = z.strictObject({
  id: ConnectionIdSchema,
  wolf: z.string().min(1),
  service: ConnectionKindSchema,
  name: z.string().min(1).max(64).regex(NO_CONTROL),
  url: ServiceUrlSchema,
  auth: ConnectionAuthSchema,
  /** Key connections only. */
  keyHeader: KeyHeaderSchema.optional(),
  /** Set when the owner approved this private-network origin; always the origin of `url`. */
  privateOrigin: ServiceOriginSchema.optional(),
  state: ConnectionStateSchema,
  /** The last failure. With `state: connected` a replacement key failed and the old one is still in use. */
  failure: z.strictObject({ ...FailureShape, permissions: PermissionsSchema.optional(), at: z.string().datetime() }).optional(),
  /** A sealed key is waiting for the wolf. */
  keyPending: z.boolean(),
  /** The wolf has yet to answer a sign-in: `start` for the address to open, `finish` for the sealed pasted address. */
  signInPending: z.enum(["start", "finish"]).optional(),
  /** The current attempt, once it has an address and until it expires. */
  signIn: ConnectionSignInSchema.optional(),
  /** Signed out, and the wolf has yet to say it deleted its copy. */
  signOutPending: z.literal(true).optional(),
  /** Other wolves use the same Google account. */
  googleShared: z.literal(true).optional(),
  updatedAt: z.string().datetime(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** A raw X25519 public key, base64url. */
export const WolfPublicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** As `keyFingerprint` in the client runtime makes it. */
export const WolfKeyFingerprintSchema = z.string().regex(/^[0-9a-f]{16}$/);
export const WolfConnectionKeySchema = z.strictObject({
  publicKey: WolfPublicKeySchema,
  fingerprint: WolfKeyFingerprintSchema,
  registeredAt: z.string().datetime(),
});
export type WolfConnectionKey = z.infer<typeof WolfConnectionKeySchema>;

const SealedSchema = z.string().startsWith("v1.").max(8192);
const SealedDeliveryShape = {
  changeId: ConnectionChangeIdSchema,
  /** `seal()` output, with the context from `connectionSealContext`. */
  sealed: SealedSchema,
  privateOrigin: ServiceOriginSchema.optional(),
};

const namesOwnOrigin = (b: { url: string; privateOrigin?: string | undefined }) =>
  b.privateOrigin === undefined || parsedUrl(b.url)?.origin === b.privateOrigin;
const OWN_ORIGIN = { message: "the approval must name the origin of the address", path: ["privateOrigin"] };
const NewConnectionShape = { id: ConnectionIdSchema, service: ConnectionKindSchema, name: ConnectionSchema.shape.name, url: ServiceUrlSchema };

/** `fingerprint` names the wolf key the browser sealed to; the hub refuses the write when that is no longer the registered one. */
export const CreateKeyConnectionBodySchema = z
  .strictObject({
    ...NewConnectionShape,
    auth: z.literal("key").optional(),
    keyHeader: KeyHeaderSchema.default("Authorization"),
    fingerprint: WolfKeyFingerprintSchema,
    ...SealedDeliveryShape,
  })
  .refine(namesOwnOrigin, OWN_ORIGIN);
/** Nothing is sealed yet. `changeId` is the first sign-in attempt. */
export const CreateSignInConnectionBodySchema = z
  .strictObject({
    ...NewConnectionShape,
    auth: z.literal("oauth"),
    privateOrigin: ServiceOriginSchema.optional(),
    changeId: ConnectionChangeIdSchema,
  })
  .refine(namesOwnOrigin, OWN_ORIGIN);
export const CreateConnectionBodySchema = z.union([CreateKeyConnectionBodySchema, CreateSignInConnectionBodySchema]);
export type CreateConnectionBody = z.input<typeof CreateConnectionBodySchema>;
/** A create body as the hub reads it, defaults applied. */
export type NewConnection = z.output<typeof CreateConnectionBodySchema>;

/** Starts a sign-in, or signs in again; `changeId` becomes the attempt's id. */
export const StartSignInBodySchema = z.strictObject({ changeId: ConnectionChangeIdSchema, privateOrigin: ServiceOriginSchema.optional() });
export type StartSignInBody = z.infer<typeof StartSignInBodySchema>;
/** `sealed` is the whole pasted address, sealed with the context from `signInSealContext`. */
export const FinishSignInBodySchema = z.strictObject({
  attemptId: ConnectionChangeIdSchema,
  changeId: ConnectionChangeIdSchema,
  fingerprint: WolfKeyFingerprintSchema,
  sealed: SealedDeliveryShape.sealed,
});
export type FinishSignInBody = z.infer<typeof FinishSignInBodySchema>;

/** A new key for an existing connection (also how a private-network approval is added). The address and header never change. */
export const ReplaceConnectionKeyBodySchema = z.strictObject({ fingerprint: WolfKeyFingerprintSchema, ...SealedDeliveryShape });
export type ReplaceConnectionKeyBody = z.infer<typeof ReplaceConnectionKeyBodySchema>;

export const ConnectionChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("key"),
    connectionId: ConnectionIdSchema,
    service: ConnectionKindSchema,
    url: ServiceUrlSchema,
    keyHeader: KeyHeaderSchema,
    ...SealedDeliveryShape,
  }),
  z.strictObject({
    kind: z.literal("disconnect"),
    connectionId: ConnectionIdSchema,
    changeId: ConnectionChangeIdSchema,
    revoke: z.boolean().optional(),
  }),
]);
export type ConnectionChange = z.infer<typeof ConnectionChangeSchema>;

const SignInTargetShape = {
  connectionId: ConnectionIdSchema,
  changeId: ConnectionChangeIdSchema,
  service: ConnectionKindSchema,
  url: ServiceUrlSchema,
  privateOrigin: ServiceOriginSchema.optional(),
};
export const SignInChangeSchema = z.discriminatedUnion("kind", [
  /** `changeId` is the attempt's id. */
  /** `client` is the owner's Google client, sealed with the context from `googleClientSealContext`. */
  z.strictObject({ kind: z.literal("sign_in_start"), ...SignInTargetShape, client: SealedSchema.optional() }),
  z.strictObject({
    kind: z.literal("sign_in_finish"),
    ...SignInTargetShape,
    attemptId: ConnectionChangeIdSchema,
    sealed: SealedSchema,
    othersUseGoogle: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("sign_out"),
    connectionId: ConnectionIdSchema,
    changeId: ConnectionChangeIdSchema,
    revoke: z.boolean().optional(),
  }),
]);
export type SignInChange = z.infer<typeof SignInChangeSchema>;

export const AckConnectionChangeBodySchema = z.discriminatedUnion("ok", [
  /** `signIn` answers a `sign_in_start`, and nothing else. */
  z.strictObject({ ok: z.literal(true), signIn: SignInOfferSchema.optional() }),
  z.strictObject({ ok: z.literal(false), ...FailureShape, permissions: PermissionsSchema.optional() }),
]);
export type AckConnectionChangeBody = z.infer<typeof AckConnectionChangeBodySchema>;

/** wolfd reports that a stored key stopped working, or works again. */
export const ConnectionStatusBodySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("connected") }),
  z.strictObject({ state: z.literal("key_failed"), ...FailureShape }),
  z.strictObject({ state: z.literal("needs_sign_in"), ...FailureShape }),
]);
export type ConnectionStatusBody = z.infer<typeof ConnectionStatusBodySchema>;

export const ToolNameSchema = z.string().min(1).max(128).regex(NO_CONTROL);
/** A digest of the raw tool definition; opaque to everyone but the wolf. */
export const DefinitionHashSchema = z.string().regex(/^[A-Za-z0-9:_-]{16,128}$/);

export const CatalogueToolSchema = z.strictObject({
  name: ToolNameSchema,
  /** Cut to the limit by wolfd; the hash covers the full definition. Render as plain text. */
  description: z.string().max(TOOL_DESCRIPTION_MAX),
  /** What the service says about itself. Not proof. */
  hints: z.strictObject({
    readOnly: z.boolean().optional(),
    destructive: z.boolean().optional(),
    idempotent: z.boolean().optional(),
    openWorld: z.boolean().optional(),
  }),
  hash: DefinitionHashSchema,
  schemaBytes: z.number().int().nonnegative(),
});
export type CatalogueTool = z.infer<typeof CatalogueToolSchema>;

/** Replaces the connection's whole catalogue. `omitted` counts the tools left out to stay within the bound. */
export const PublishCatalogueBodySchema = z.strictObject({
  capturedAt: z.string().datetime(),
  tools: z.array(CatalogueToolSchema).max(CATALOGUE_TOOLS_MAX),
  omitted: z.number().int().nonnegative().optional(),
});
export type PublishCatalogueBody = z.infer<typeof PublishCatalogueBodySchema>;

/** A tool with no rule is off. `ask`: every call waits for the owner (schema/connections/tool-asks.ts). */
export const ToolRuleSchema = z.discriminatedUnion("mode", [
  z.strictObject({ tool: ToolNameSchema, mode: z.literal("off") }),
  z.strictObject({ tool: ToolNameSchema, mode: z.literal("allow"), hash: DefinitionHashSchema }),
  z.strictObject({ tool: ToolNameSchema, mode: z.literal("ask"), hash: DefinitionHashSchema }),
]);
export type ToolRule = z.infer<typeof ToolRuleSchema>;
export const PutToolRulesBodySchema = z.strictObject({ rules: z.array(ToolRuleSchema).min(1).max(CATALOGUE_TOOLS_MAX) });
export type PutToolRulesBody = z.infer<typeof PutToolRulesBodySchema>;

/** A pack block: one tool of a service, or with no `tool` the whole service. `service` is a kind (`posthog`) or an exact origin; `other` blocks nothing. */
export const ServiceBlockSchema = z.strictObject({
  service: z.union([z.literal("posthog"), ServiceOriginSchema]),
  tool: ToolNameSchema.optional(),
});
export type ServiceBlock = z.infer<typeof ServiceBlockSchema>;

/** `changed`: allowed once, but the definition differs now, so it is off until reviewed. `unavailable`: has a rule, no longer listed. */
export const ToolStatusSchema = z.enum(["allowed", "ask", "off", "changed", "blocked", "unavailable"]);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

export const ConnectionToolSchema = z.strictObject({
  ...CatalogueToolSchema.shape,
  /** These four are absent for an `unavailable` tool. */
  description: CatalogueToolSchema.shape.description.optional(),
  hints: CatalogueToolSchema.shape.hints.optional(),
  hash: DefinitionHashSchema.optional(),
  schemaBytes: CatalogueToolSchema.shape.schemaBytes.optional(),
  mode: z.enum(["off", "allow", "ask"]),
  status: ToolStatusSchema,
});
export type ConnectionTool = z.infer<typeof ConnectionToolSchema>;

export const ListConnectionsResponseSchema = z.strictObject({
  connections: z.array(ConnectionSchema),
  /** Absent until the wolf has registered one. The browser remembers the fingerprint and stops on a change. */
  wolfKey: WolfConnectionKeySchema.optional(),
});
export type ListConnectionsResponse = z.infer<typeof ListConnectionsResponseSchema>;

export const ConnectionResponseSchema = z.strictObject({ connection: ConnectionSchema });
export const ConnectionDetailResponseSchema = z.strictObject({
  connection: ConnectionSchema,
  /** One page, in the service's order, unavailable tools last. */
  tools: z.array(ConnectionToolSchema),
  total: z.number().int().nonnegative(),
  next: z.string().nullable(),
  /** Null until the wolf has published a list. */
  capturedAt: z.string().datetime().nullable(),
  /** As the wolf published it: tools left out of its list to stay within the bound. */
  omitted: z.number().int().nonnegative().optional(),
});
export type ConnectionDetailResponse = z.infer<typeof ConnectionDetailResponseSchema>;

export const ListConnectionChangesResponseSchema = z.strictObject({ changes: z.array(z.union([ConnectionChangeSchema, SignInChangeSchema])) });
export type ListConnectionChangesResponse = z.infer<typeof ListConnectionChangesResponseSchema>;

/** `include=ask`: also the ask-first rules. Without it they are left out, because an older strict reader would refuse the whole answer. */
export const ConnectionRulesQuerySchema = z.strictObject({ include: z.literal("ask").optional(), google: z.literal("1").optional() });

const RuleRefSchema = z.strictObject({ tool: ToolNameSchema, hash: DefinitionHashSchema });

/**
 * The current rules, read before every call and never cached. Only connections that may be used are listed (not off or disconnecting).
 * The address and header are deliberately absent: wolfd uses the ones it stored with the key.
 */
export const ConnectionRulesResponseSchema = z.strictObject({
  connections: z.array(
    z.strictObject({
      id: ConnectionIdSchema,
      service: ConnectionKindSchema,
      allow: z.array(RuleRefSchema),
      /** Sent only when non-empty, and never also in `allow`: an older strict reader refuses the whole answer, so nothing runs. */
      ask: z.array(RuleRefSchema).min(1).optional(),
    }),
  ),
  /** Applied over any allow. */
  blocks: z.array(ServiceBlockSchema),
});
export type ConnectionRulesResponse = z.infer<typeof ConnectionRulesResponseSchema>;

/** Set to "3" by a supervisor that opened a pipe there, on which a stopping wolfd writes these bytes. */
export const SIGN_IN_PIPE_ENV = "WOLFPACK_SIGN_IN_PIPE";
/** A renewed sign-in is still to be saved: wait longer before SIGKILL. */
export const SIGN_IN_SAVING = "S";
/** It is saved: the usual wait applies again. */
export const SIGN_IN_SAVED = "D";

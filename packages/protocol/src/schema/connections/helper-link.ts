/** Between the helper and the hub. The helper always calls out; after enrolling it sends its token. */
import { z } from "zod";
import {
  CONNECTIONS_PER_WOLF_MAX,
  ConnectionSchema,
  HelperRefusalCodeSchema,
  KeyCodeSchema,
  PublishCatalogueBodySchema,
  ReasonCodeSchema,
  WolfPublicKeySchema,
} from "./connections.js";
import {
  AddressSchema,
  canonicalJson,
  DefinitionSchema,
  HashSchema,
  IdSchema,
  MAX_STATEMENT_BYTES,
  MAX_WOLVES,
  ServiceSchema,
  TimeSchema,
  HelperToolNameSchema,
  UserSchema,
  WolvesSchema,
} from "./helper.js";
import { ToolAskArgsJsonSchema, ToolAskIdSchema, ToolAskStateSchema } from "./tool-asks.js";

export const HELPER_CHANGES_PER_DELIVERY_MAX = 16;
export const HELPER_LOCAL_DISCONNECTS_MAX = 64;
/** Every user's connections together. */
export const HELPER_SERVICES_MAX = MAX_WOLVES * CONNECTIONS_PER_WOLF_MAX;
/** Of one delivery as compact JSON in UTF-8. The hub adds changes in version order until the next one does not fit. */
export const HELPER_DELIVERY_MAX_BYTES = 4 * 1024 * 1024;
export const HELPER_ASKS_MAX = 100;
/** Of one catalogue body as compact JSON in UTF-8, under the hub's 2 MiB. The helper leaves out tools to fit and counts them in `omitted`. */
export const HELPER_CATALOGUE_MAX_BYTES = 1536 * 1024;

/** SHA-256 of the hub's signing public key (SPKI DER). The administrator reads it on the hub's command line. */
export const HubKeyFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** Made by the hub, short-lived, works once. */
export const HelperEnrolCodeSchema = z.string().regex(/^[A-Za-z0-9-]{16,64}$/);
export const HelperTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);

export const HelperEnrolBodySchema = z.strictObject({
  code: HelperEnrolCodeSchema,
  hostId: IdSchema,
  helperId: IdSchema,
  publicKey: WolfPublicKeySchema,
  wolves: z.array(z.strictObject({ user: UserSchema, wolfIds: WolvesSchema })).max(MAX_WOLVES),
});
export type HelperEnrolBody = z.infer<typeof HelperEnrolBodySchema>;
/** The helper keeps `hubKey` (PEM) only if its fingerprint is the one the administrator gave. `sealedToken`: its token, sealed to its public key. */
export const HelperEnrolResponseSchema = z.strictObject({ hubKey: z.string().max(1000), sealedToken: z.string().max(1000) });
export type HelperEnrolResponse = z.infer<typeof HelperEnrolResponseSchema>;

export const HelperSignedChangeSchema = z.strictObject({
  statement: z.string().max(MAX_STATEMENT_BYTES),
  signature: z.string().max(128),
  sealed: z.string().max(8192).optional(),
});
/** In version order. `declined`: asks the owner refused; taking access away needs no signature. */
export const HelperDeliveryResponseSchema = z
  .strictObject({
    changes: z.array(HelperSignedChangeSchema).max(HELPER_CHANGES_PER_DELIVERY_MAX),
    declined: z.array(ToolAskIdSchema).max(HELPER_ASKS_MAX),
  })
  .refine((d) => new TextEncoder().encode(JSON.stringify(d)).length <= HELPER_DELIVERY_MAX_BYTES, "the delivery is too large");
export type HelperDeliveryResponse = z.infer<typeof HelperDeliveryResponseSchema>;

const VersionSchema = z.number().int().nonnegative();
const ackShape = { changeId: IdSchema, version: VersionSchema };
/** `version` is the helper's now. A waiting change is acknowledged again once confirmed, rejected or expired. */
export const HelperAckBodySchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("applied"), ...ackShape }),
  z.strictObject({ outcome: z.literal("waiting"), ...ackShape }),
  z.strictObject({ outcome: z.literal("refused"), code: HelperRefusalCodeSchema, ...ackShape }),
]);
export type HelperAckBody = z.infer<typeof HelperAckBodySchema>;

/** One ask and what became of it. The only report that carries a call's arguments. */
const askReport = z.strictObject({
  id: ToolAskIdSchema,
  user: UserSchema,
  service: ServiceSchema,
  tool: HelperToolNameSchema,
  definition: DefinitionSchema,
  argsJson: ToolAskArgsJsonSchema,
  /** Where the call goes, as the signed key change gave it. */
  address: AddressSchema,
  /** The SHA-256 of the sealed key that the call would use: another key makes another digest. */
  keyGeneration: HashSchema,
  thread: z.string().min(1).max(200).optional(),
  state: ToolAskStateSchema,
  filedAt: TimeSchema,
  expiresAt: TimeSchema,
  reason: ReasonCodeSchema.optional(),
  /** `done` only: the service answered with an error. */
  serviceError: z.boolean().optional(),
});
export const HelperAskBodySchema = askReport.refine((a) => a.serviceError === undefined || a.state === "done", "serviceError comes with done only");
export type HelperAskBody = z.infer<typeof HelperAskBodySchema>;

/** The text whose SHA-256, in hex, an `approval` change names. It fits one ask only. */
export const helperAskDigestText = ({
  id,
  expiresAt,
  user,
  service,
  tool,
  definition,
  argsJson,
  address,
  keyGeneration,
}: Pick<HelperAskBody, "id" | "expiresAt" | "user" | "service" | "tool" | "definition" | "argsJson" | "address" | "keyGeneration">): string =>
  canonicalJson({ id, expiresAt, user, service, tool, definition, argsJson, address, keyGeneration });

const listOf = { user: UserSchema, service: ServiceSchema };
/** One service's tools as the service lists them now, or why they could not be read. A list replaces the last one. */
export const HelperCatalogueBodySchema = z
  .union([
    z.strictObject({ ...listOf, ...PublishCatalogueBodySchema.shape }),
    z.strictObject({ ...listOf, failed: ConnectionSchema.shape.catalogueFailed.unwrap() }),
  ])
  .refine((b) => new TextEncoder().encode(JSON.stringify(b)).length <= HELPER_CATALOGUE_MAX_BYTES, "the catalogue is too large");
export type HelperCatalogueBody = z.infer<typeof HelperCatalogueBodySchema>;

export const HelperStatusBodySchema = z.strictObject({
  version: VersionSchema,
  /** Some answers have not reached the hub yet. */
  unsent: z.literal(true).optional(),
  waiting: z
    .array(
      z.strictObject({
        changeId: IdSchema,
        user: UserSchema,
        kind: z.enum(["key", "rules", "blocks"]),
        service: ServiceSchema.optional(),
        keyCode: KeyCodeSchema.optional(),
        expiresAt: TimeSchema,
      }),
    )
    .max(HELPER_CHANGES_PER_DELIVERY_MAX),
  localDisconnects: z.array(z.strictObject({ user: UserSchema, service: ServiceSchema, at: TimeSchema })).max(HELPER_LOCAL_DISCONNECTS_MAX),
  services: z.array(z.strictObject({ user: UserSchema, service: ServiceSchema, readableByWolf: z.literal(true).optional() })).max(HELPER_SERVICES_MAX),
});
export type HelperStatusBody = z.infer<typeof HelperStatusBodySchema>;

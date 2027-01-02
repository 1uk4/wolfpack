/** The change the hub signs and the helper applies: its schema and its one text form. Browsers import this, so no Node here. */
import { z } from "zod";

export const IdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const ServiceSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const HelperToolNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\u0000-\u001f\u007f]+$/);
export const HashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const DefinitionSchema = z.string().regex(/^[A-Za-z0-9:_-]{16,128}$/);

const url = (s: string): URL | undefined => {
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !u.hash && !u.hostname.endsWith(".") ? u : undefined;
  } catch {
    return undefined;
  }
};
export const AddressSchema = z
  .string()
  .max(2048)
  .refine((s) => url(s) !== undefined);
export const HeaderSchema = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .refine((h) => !["host", "cookie", "content-length", "content-type", "connection", "transfer-encoding"].includes(h.toLowerCase()));

export const RuleSchema = z.discriminatedUnion("mode", [
  z.strictObject({ tool: HelperToolNameSchema, mode: z.literal("off") }),
  z.strictObject({ tool: HelperToolNameSchema, mode: z.literal("allow"), definition: DefinitionSchema }),
  z.strictObject({ tool: HelperToolNameSchema, mode: z.literal("ask"), definition: DefinitionSchema }),
]);
const BlockTargetSchema = z
  .string()
  .max(300)
  .refine((s) => ServiceSchema.safeParse(s).success || url(s)?.origin === s);
export const BlockSchema = z.strictObject({ service: BlockTargetSchema, tool: HelperToolNameSchema.optional() });

const MAX_RULES = 1000;
export const MAX_WOLVES = 64;
export const MAX_STATEMENT_BYTES = 1024 * 1024;
export const UserSchema = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
export const WolvesSchema = z
  .array(IdSchema)
  .min(1)
  .max(MAX_WOLVES)
  .refine((w) => w.every((id, i) => i === 0 || w[i - 1]! < id));

const ChangeSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("key"),
      service: ServiceSchema,
      serviceKind: ServiceSchema,
      sealedSha256: HashSchema,
      address: AddressSchema,
      header: HeaderSchema,
      privateOrigin: z.string().max(300).optional(),
      /** This key, or an earlier one of this connection, lay in the wolf's files. */
      movedFromWolf: z.literal(true).optional(),
    })
    .refine((c) => (c.privateOrigin === undefined ? url(c.address)?.protocol === "https:" : url(c.address)?.origin === c.privateOrigin)),
  z.strictObject({ kind: z.literal("rules"), service: ServiceSchema, rules: z.array(RuleSchema).min(1).max(MAX_RULES) }),
  z.strictObject({ kind: z.literal("blocks"), blocks: z.array(BlockSchema).max(200) }),
  z.strictObject({ kind: z.literal("disconnect"), service: ServiceSchema }),
  z.strictObject({ kind: z.literal("approval"), digest: HashSchema }),
]);

export const TimeSchema = z.number().int().nonnegative();
export const StatementSchema = z.strictObject({
  format: z.literal(1),
  hostId: IdSchema,
  helperId: IdSchema,
  user: UserSchema,
  wolves: WolvesSchema,
  version: z.number().int().positive(),
  changeId: IdSchema,
  deviceId: IdSchema,
  issuedAt: TimeSchema,
  expiresAt: TimeSchema,
  change: ChangeSchema,
});
export type Statement = z.infer<typeof StatementSchema>;

/** The one text form of a statement, for signer and verifier: compact JSON, keys sorted by code unit, undefined members left out. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new Error("not JSON");
  const members = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${members.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** What is signed and verified, as UTF-8. */
export const signedText = (statement: string): string => `wolfpack-helper-statement-v1\n${statement}`;

/**
 * What the seal of a key for the helper is bound to (`seal()` in the client runtime takes it as its context). It holds all that says
 * where the key goes, so a key sealed for one address cannot be sent to another, and a change of address needs the key typed again.
 * Every value is the one the signed statement carries, character for character.
 */
export function helperKeySealContext(c: {
  hostId: string;
  /** The Linux user the statement names. */
  user: string;
  changeId: string;
  service: string;
  serviceKind: string;
  address: string;
  header: string;
  privateOrigin?: string | undefined;
  movedFromWolf?: boolean | undefined;
}): { hostId: string; cmdId: string; slot: string } {
  const slot = canonicalJson(["helper_key", c.user, c.service, c.serviceKind, c.address, c.header, c.privateOrigin ?? null, c.movedFromWolf ?? false]);
  return { hostId: c.hostId, cmdId: c.changeId, slot };
}

/** The key code of a sealed key, from the hex of its SHA-256: 16 characters in groups of four. */
export const keyCodeOf = (sealedSha256: string): string => sealedSha256.slice(0, 16).match(/.{4}/g)!.join("-");

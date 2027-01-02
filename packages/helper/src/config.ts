import { createPublicKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { isOwnedReadOnly } from "./platform.js";
import { IdSchema, MAX_WOLVES, UserSchema } from "./statement.js";

const ConfigSchema = z.strictObject({
  format: z.literal(1),
  hostId: IdSchema,
  helperId: IdSchema,
  hubKey: z.string().startsWith("-----BEGIN PUBLIC KEY-----"),
  wolves: z.array(z.strictObject({ user: UserSchema, wolfIds: z.array(IdSchema).min(1).max(MAX_WOLVES) })),
});

export type Config = Omit<z.infer<typeof ConfigSchema>, "hubKey"> & { hubKey: KeyObject };

export function loadConfig(path: string, owner: number): Config {
  let text: string;
  try {
    if (!isOwnedReadOnly(path, owner)) throw new Error();
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`config ${path} must be a file owned by uid ${owner}, in a folder of the same owner, that others cannot write`);
  }
  let parsed: z.infer<typeof ConfigSchema>;
  let hubKey: KeyObject;
  try {
    parsed = ConfigSchema.parse(JSON.parse(text));
    hubKey = createPublicKey(parsed.hubKey);
  } catch {
    throw new Error(`config ${path} is not valid`);
  }
  if (hubKey.asymmetricKeyType !== "ed25519") throw new Error(`config ${path}: hubKey is not an Ed25519 key`);
  const users = parsed.wolves.map((w) => w.user);
  const ids = parsed.wolves.flatMap((w) => w.wolfIds);
  if (new Set(users).size !== users.length || new Set(ids).size !== ids.length) throw new Error(`config ${path}: a user or wolf is listed twice`);
  return { ...parsed, hubKey };
}

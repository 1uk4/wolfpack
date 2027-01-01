import { join } from "node:path";
import { z } from "zod";
import { IdSchema, UserSchema } from "../statement.js";
import { WORK } from "./layout.js";
import { Refusal, type Sys } from "./sys.js";

const DeploySchema = z.strictObject({
  layout: z.enum(["server", "user"]),
  version: z.string().regex(/^[0-9a-f]{16}$/),
  hostId: IdSchema,
  hubKey: z.string(),
  wolves: z.array(z.strictObject({ user: UserSchema, wolfIds: z.array(IdSchema) })),
  address: z.strictObject({ host: z.string(), port: z.number() }),
});
export type Deploy = z.infer<typeof DeploySchema>;

const RecordSchema = z.strictObject({
  format: z.literal(1),
  groups: z.array(z.string()),
  initialized: IdSchema.optional(),
  done: DeploySchema.optional(),
  pending: DeploySchema.optional(),
  previous: z.string().optional(),
  removing: z.boolean().optional(),
  keeping: z.boolean().optional(),
});
export type Installed = z.infer<typeof RecordSchema>;

export const RECORD = join(WORK, "install.json");

export function loadRecord(sys: Sys): Installed | undefined {
  if (!sys.stat(RECORD)) return undefined;
  try {
    return RecordSchema.parse(JSON.parse(sys.read(RECORD).toString("utf8")));
  } catch {
    throw new Refusal(`The record of this installation (${RECORD}) is damaged. Nothing was changed. Restore it from a backup before trying again.`);
  }
}

export function saveRecord(sys: Sys, record: Installed): void {
  sys.mkdir(WORK, 0o700);
  sys.write(RECORD, JSON.stringify(record), 0o600);
}

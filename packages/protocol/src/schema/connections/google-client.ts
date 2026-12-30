import { z } from "zod";

const GoogleClientIdSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/);
const GoogleClientSecretSchema = z.string().regex(/^[\x21-\x7e]{8,200}$/);

export const PutGoogleClientBodySchema = z.strictObject({ clientId: GoogleClientIdSchema, clientSecret: GoogleClientSecretSchema });
export type PutGoogleClientBody = z.infer<typeof PutGoogleClientBodySchema>;

export const GoogleClientStatusSchema = z.discriminatedUnion("set", [
  z.strictObject({ set: z.literal(false) }),
  z.strictObject({ set: z.literal(true), clientId: GoogleClientIdSchema }),
]);
export type GoogleClientStatus = z.infer<typeof GoogleClientStatusSchema>;

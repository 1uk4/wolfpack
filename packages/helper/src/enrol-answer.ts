import { z } from "zod";
import { IdSchema } from "./statement.js";

export const EnrolAnswerSchema = z.union([
  z.object({ error: z.string() }),
  z.object({ helperId: IdSchema, hubKey: z.string(), helperKeyFingerprint: z.string(), held: z.array(z.object({ user: z.string(), service: z.string() })) }),
]);
export type EnrolAnswer = z.infer<typeof EnrolAnswerSchema>;

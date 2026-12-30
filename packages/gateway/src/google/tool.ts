import { z } from "zod";
import { definitionHash } from "../definition-hash.js";
import type { ApprovalRequest } from "../approval.js";
import type { ListedTool } from "../client.js";
import type { Session } from "./api.js";

export type Ask = Pick<ApprovalRequest, "summary" | "precondition" | "emailGuests">;

export interface Tool {
  listed: ListedTool;
  schema: z.ZodType;
  run(args: unknown, google: Session): Promise<string | Ask>;
}

export function tool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  run: (args: z.output<S>, google: Session) => Promise<string | Ask>,
): Tool {
  const definition = { name, description, inputSchema: z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown> };
  return { listed: { name, definition, hash: definitionHash(definition) }, schema, run: (args, google) => run(args as z.output<S>, google) };
}

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/, "not an id Google uses");

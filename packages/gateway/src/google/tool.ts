import { z } from "zod";
import { definitionHash } from "../definition-hash.js";
import { GatewayError } from "../errors.js";
import type { ApprovalRequest } from "../approval.js";
import type { ListedTool } from "../client.js";
import type { Session } from "./api.js";

export type Ask = Pick<ApprovalRequest, "summary" | "precondition" | "emailGuests">;

export interface Tool {
  listed: ListedTool;
  schema: z.ZodType;
  run(args: unknown, google: Session): Promise<string | Ask>;
  hold(args: unknown, google: Session): Promise<Ask>;
  approved(args: unknown, google: Session, approval: Approval): Promise<string>;
  invites: boolean;
}

export type Approval = Pick<ApprovalRequest, "precondition" | "emailGuests">;

interface Approved<A> {
  approved?: (args: A, google: Session, approval: Approval) => Promise<string>;
  invites?: boolean;
  hold?: (args: A, google: Session) => Promise<Ask>;
}

export function tool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  run: (args: z.output<S>, google: Session) => Promise<string | Ask>,
  { approved, invites = false, hold }: Approved<z.output<S>> = {},
): Tool {
  const definition = { name, description, inputSchema: z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown> };
  return {
    listed: { name, definition, hash: definitionHash(definition) },
    schema,
    invites,
    run: (args, google) => run(args as z.output<S>, google),
    hold: async (args, google) => (hold ? hold(args as z.output<S>, google) : { summary: `Call ${name} on google.`, emailGuests: false }),
    async approved(args, google, approval) {
      if (approved) return approved(args as z.output<S>, google, approval);
      const result = approval.precondition ? undefined : await run(args as z.output<S>, google);
      if (typeof result !== "string") throw new GatewayError("refused", "the approval does not fit this call");
      return result;
    },
  };
}

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/, "not an id Google uses");

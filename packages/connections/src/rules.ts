import { ConnectionRulesResponseSchema, type ConnectionRulesResponse } from "@wolfpack/protocol";

export interface RuleSource {
  rules(): Promise<ConnectionRulesResponse>;
}

export async function readRules(source: RuleSource): Promise<ConnectionRulesResponse> {
  const read = ConnectionRulesResponseSchema.safeParse(await source.rules());
  if (!read.success) throw new Error("the service rules are not usable");
  return read.data;
}

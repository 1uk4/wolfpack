export interface ToolRule {
  allow: boolean;
  definitionHash: string;
}

export type Refusal = "off" | "blocked" | "changed" | "missing";
export type Decision = { allowed: true } | { allowed: false; reason: Refusal };

export interface DecisionInput {
  tool: string;
  rule: ToolRule | undefined;
  blocked: readonly string[];
  currentHash: string | undefined;
}

export function decide({ tool, rule, blocked, currentHash }: DecisionInput): Decision {
  const refuse = (reason: Refusal): Decision => ({ allowed: false, reason });
  if (blocked.includes(tool)) return refuse("blocked");
  if (rule?.allow !== true) return refuse("off");
  if (currentHash === undefined) return refuse("missing");
  if (currentHash !== rule.definitionHash) return refuse("changed");
  return { allowed: true };
}

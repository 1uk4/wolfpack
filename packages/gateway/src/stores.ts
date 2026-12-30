import type { ToolRule } from "./rules.js";

export interface KeyStore {
  read(serviceId: string): Promise<string | undefined>;
  write(serviceId: string, key: string): Promise<void>;
  delete(serviceId: string): Promise<void>;
}

export interface ServiceRules {
  tools: Readonly<Record<string, ToolRule>>;
  blocked: readonly string[];
}

export interface RuleStore {
  read(serviceId: string): Promise<ServiceRules>;
}

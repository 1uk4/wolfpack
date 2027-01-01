import type { OAuthSession, TokenSet } from "./oauth/types.js";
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

export interface StoredSignIn {
  session: OAuthSession;
  tokens: TokenSet;
  savedAtMs: number;
  needsSignIn?: boolean;
}

export interface LockedSignIn {
  read(): Promise<StoredSignIn | undefined>;
  write(signIn: StoredSignIn): Promise<void>;
  delete(): Promise<void>;
}

export interface TokenStore {
  read(connectionId: string): Promise<StoredSignIn | undefined>;
  /** Runs one holder at a time per connection, across processes. All changes go through here. */
  locked<T>(connectionId: string, run: (entry: LockedSignIn) => Promise<T>): Promise<T>;
}

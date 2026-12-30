export const REDIRECT_URI = "http://127.0.0.1:47814/";

export type TokenAuthMethod = "none" | "client_secret_basic" | "client_secret_post";

export interface OAuthClient {
  id: string;
  secret?: string;
  authMethod: TokenAuthMethod;
}

export interface OAuthSession {
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  client: OAuthClient;
  resource?: string;
  approvedPrivateOrigin?: string;
}

export interface SignInAttempt {
  state: string;
  verifier: string;
  scopes: string[];
  required: string[];
  issRequired: boolean;
  session: OAuthSession;
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAtMs?: number;
  scopes?: string[];
}

export interface Limits {
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

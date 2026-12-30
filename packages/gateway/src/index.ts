import { connectServiceOn, type ServiceConnection, type ServiceOptions } from "./client.js";
import { guardedRequesterOn, type Requester, type RequesterOptions } from "./guarded-fetch.js";
import { systemNetwork } from "./network.js";
import { tokenKeeperOn, type TokenKeeper } from "./oauth/renewal.js";
import { finishSignInOn, startSignInOn, type FinishOptions, type SignedIn, type SignInOptions, type SignInStart } from "./oauth/sign-in.js";
import { refreshTokensOn, revokeTokenOn } from "./oauth/tokens.js";
import type { TokenStore } from "./stores.js";
import type { Limits, OAuthSession, SignInAttempt, TokenSet } from "./oauth/types.js";

export type { ApprovalPort, ApprovalRequest, RunApproved } from "./approval.js";
export type { CallOutcome, ListedTool, ServiceConnection, ServiceOptions, ToolListing } from "./client.js";
export { definitionHash } from "./definition-hash.js";
export { GatewayError, type FailureKind } from "./errors.js";
export { createGoogleBackend, type GoogleBackend, type GoogleBackendOptions } from "./google/backend.js";
export { LOCKED_TOOLS } from "./google/gmail.js";
export type { GuardedRequest, GuardedResponse, Requester, RequesterOptions } from "./guarded-fetch.js";
export { decide, type Decision, type DecisionInput, type Refusal, type ToolRule } from "./rules.js";
export { checkDelivered, createDeliveryRecord, type DeliveredParts, type DeliveryCheck, type DeliveryRecord } from "./schema-delivery.js";
export { describeSchema, type Delivery, type Described } from "./schema-outline.js";
export type { FinishOptions, PremadeClient, Provider, SignedIn, SignInOptions, SignInStart } from "./oauth/sign-in.js";
export type { Limits, OAuthClient, OAuthSession, SignInAttempt, TokenAuthMethod, TokenSet } from "./oauth/types.js";
export type { TokenKeeper } from "./oauth/renewal.js";
export type { KeyStore, LockedSignIn, RuleStore, ServiceRules, StoredSignIn, TokenStore } from "./stores.js";

export const connectService = (options: ServiceOptions): Promise<ServiceConnection> => connectServiceOn(systemNetwork, options);

export const guardedRequester = (options: RequesterOptions): Requester => guardedRequesterOn(systemNetwork, options);

export const startSignIn = (options: SignInOptions): Promise<SignInStart> => startSignInOn(systemNetwork, options);

export const finishSignIn = (attempt: SignInAttempt, pasted: string, options: FinishOptions): Promise<SignedIn> =>
  finishSignInOn(systemNetwork, attempt, pasted, options);

export const refreshTokens = (session: OAuthSession, refreshToken: string, limits: Limits): Promise<TokenSet> =>
  refreshTokensOn(systemNetwork, session, refreshToken, limits);

export const revokeToken = (session: OAuthSession, token: string, hint: "access_token" | "refresh_token", limits: Limits): Promise<boolean> =>
  revokeTokenOn(systemNetwork, session, token, hint, limits);

export const tokenKeeper = (store: TokenStore): TokenKeeper => tokenKeeperOn(systemNetwork, store);

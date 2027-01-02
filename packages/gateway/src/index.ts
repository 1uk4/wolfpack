import { connectServiceOn, type ServiceConnection, type ServiceOptions } from "./client.js";
import { guardedRequesterOn, type Requester, type RequesterOptions } from "./guarded-fetch.js";
import { systemNetwork, type Network } from "./network.js";
import { tokenKeeperOn, type TokenKeeper } from "./oauth/renewal.js";
import { finishSignInOn, startSignInOn, type FinishOptions, type SignedIn, type SignInOptions, type SignInStart } from "./oauth/sign-in.js";
import { refreshTokensOn, revokeTokenOn } from "./oauth/tokens.js";
import type { TokenStore } from "./stores.js";
import type { Limits, OAuthSession, SignInAttempt, TokenSet } from "./oauth/types.js";

export type { ApprovalPort, ApprovalRequest, RunApproved } from "./approval.js";
export type { CallOutcome, ListedTool, ServiceConnection, ServiceOptions, ToolListing } from "./client.js";
export { keyFault } from "./client.js";
export { definitionHash } from "./definition-hash.js";
export { GatewayError, type FailureKind } from "./errors.js";
export { createGoogleBackend, type GoogleBackend, type GoogleBackendOptions } from "./google/backend.js";
export { LOCKED_TOOLS } from "./google/gmail.js";
export { googleProvider, googleScopes, googleScopesGranted, type GoogleChoice } from "./google/presets.js";
export type { Address, Network } from "./network.js";
export type { GuardedRequest, GuardedResponse, Requester, RequesterOptions } from "./guarded-fetch.js";
export { decide, type Decision, type DecisionInput, type Refusal, type ToolRule } from "./rules.js";
export { checkDelivered, createDeliveryRecord, type DeliveredParts, type DeliveryCheck, type DeliveryRecord } from "./schema-delivery.js";
export { describeSchema, type Delivery, type Described } from "./schema-outline.js";
export type { FinishOptions, PremadeClient, Provider, SignedIn, SignInOptions, SignInStart } from "./oauth/sign-in.js";
export type { Limits, OAuthClient, OAuthSession, SignInAttempt, TokenAuthMethod, TokenSet } from "./oauth/types.js";
export type { TokenKeeper } from "./oauth/renewal.js";
export type { KeyStore, LockedSignIn, RuleStore, ServiceRules, StoredSignIn, TokenStore } from "./stores.js";

export function gatewayOn(network: Network) {
  return {
    connectService: (options: ServiceOptions): Promise<ServiceConnection> => connectServiceOn(network, options),
    guardedRequester: (options: RequesterOptions): Requester => guardedRequesterOn(network, options),
    startSignIn: (options: SignInOptions): Promise<SignInStart> => startSignInOn(network, options),
    finishSignIn: (attempt: SignInAttempt, pasted: string, options: FinishOptions): Promise<SignedIn> => finishSignInOn(network, attempt, pasted, options),
    revokeToken: (session: OAuthSession, token: string, hint: "access_token" | "refresh_token", limits: Limits): Promise<boolean> =>
      revokeTokenOn(network, session, token, hint, limits),
    tokenKeeper: (store: TokenStore): TokenKeeper => tokenKeeperOn(network, store),
  };
}

export const { connectService, guardedRequester, startSignIn, finishSignIn, revokeToken, tokenKeeper } = gatewayOn(systemNetwork);

export const refreshTokens = (session: OAuthSession, refreshToken: string, limits: Limits): Promise<TokenSet> =>
  refreshTokensOn(systemNetwork, session, refreshToken, limits);

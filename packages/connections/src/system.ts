import { connectService, gatewayOn, guardedRequester, type Network } from "@wolfpack/gateway";
import type { ConnectionsOptions } from "./connections.js";
import { GOOGLE_ORIGINS } from "./google.js";
import { systemOAuth, type OAuthPort } from "./sign-ins.js";

const oauthOf = ({ startSignIn, finishSignIn, revokeToken, tokenKeeper }: OAuthPort): OAuthPort => ({ startSignIn, finishSignIn, revokeToken, tokenKeeper });

export function systemServices(network?: Network): Pick<ConnectionsOptions, "connect" | "oauth" | "requester"> {
  const gateway = network ? gatewayOn(network) : undefined;
  return {
    connect: gateway?.connectService ?? connectService,
    oauth: gateway ? oauthOf(gateway) : systemOAuth,
    requester: (gateway?.guardedRequester ?? guardedRequester)({ allowedOrigins: [...GOOGLE_ORIGINS] }),
  };
}

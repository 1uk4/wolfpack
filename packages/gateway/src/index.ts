import { connectServiceOn, type ServiceConnection, type ServiceOptions } from "./client.js";
import { systemNetwork } from "./network.js";

export type { ApprovalPort, ApprovalRequest, RunApproved } from "./approval.js";
export type { CallOutcome, ListedTool, ServiceConnection, ServiceOptions, ToolListing } from "./client.js";
export { definitionHash } from "./definition-hash.js";
export { GatewayError, type FailureKind } from "./errors.js";
export { createGoogleBackend, type GoogleBackend, type GoogleBackendOptions } from "./google/backend.js";
export { LOCKED_TOOLS } from "./google/gmail.js";
export type { GoogleHttp, GoogleRequest, GoogleResponse } from "./google/http.js";
export { decide, type Decision, type DecisionInput, type Refusal, type ToolRule } from "./rules.js";
export type { KeyStore, RuleStore, ServiceRules } from "./stores.js";

export const connectService = (options: ServiceOptions): Promise<ServiceConnection> => connectServiceOn(systemNetwork, options);

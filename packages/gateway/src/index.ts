import { connectServiceOn, type ServiceConnection, type ServiceOptions } from "./client.js";
import { guardedRequesterOn, type Requester, type RequesterOptions } from "./guarded-fetch.js";
import { systemNetwork } from "./network.js";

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
export type { KeyStore, RuleStore, ServiceRules } from "./stores.js";

export const connectService = (options: ServiceOptions): Promise<ServiceConnection> => connectServiceOn(systemNetwork, options);

export const guardedRequester = (options: RequesterOptions): Requester => guardedRequesterOn(systemNetwork, options);

import {
  createGoogleBackend,
  GatewayError,
  type ApprovalPort,
  type Requester,
  type RunApproved,
  type ServiceConnection,
  type ServiceRules,
} from "@wolfpack/gateway";
import { GOOGLE_GMAIL_ORIGIN, googleBlocks, type ConnectionRulesResponse } from "@wolfpack/protocol";

export const GOOGLE_ORIGINS = [GOOGLE_GMAIL_ORIGIN, "https://www.googleapis.com"] as const;

interface GoogleServiceOptions {
  connectionId: string;
  accessToken: () => Promise<string>;
  requester: Requester;
  retired: AbortSignal;
  rules: () => Promise<ConnectionRulesResponse>;
  approvals?: ApprovalPort | undefined;
}

export type GoogleService = ServiceConnection & { runApproved: RunApproved };

function rulesFor({ connections, blocks }: ConnectionRulesResponse, connectionId: string): ServiceRules {
  const held = connections.find((c) => c.id === connectionId);
  const tools = Object.fromEntries([...(held?.allow ?? []), ...(held?.ask ?? [])].map((r) => [r.tool, { allow: true, definitionHash: r.hash }]));
  const mine = googleBlocks(blocks).filter((b) => b.service === held?.service || b.service === GOOGLE_ORIGINS[1]);
  return { tools, blocked: mine.some((b) => b.tool === undefined) ? Object.keys(tools) : mine.map((b) => b.tool!) };
}

export function googleService({ connectionId, accessToken, requester, retired, rules, approvals }: GoogleServiceOptions): GoogleService {
  const { listTools, callTool, runApproved } = createGoogleBackend({
    connectionId,
    approvals,
    rules: { read: async () => rulesFor(await rules(), connectionId) },
    // Asked before every request, so the second one of an update is refused too.
    http: async (request) => {
      if (retired.aborted) throw new GatewayError("refused", "this service was disconnected or its sign-in replaced");
      return requester(request);
    },
    accessToken,
  });
  return { listTools, callTool, runApproved, close: async () => {} };
}

import type { CallOutcome } from "./client.js";

export interface ApprovalRequest {
  connectionId: string;
  tool: string;
  args: unknown;
  summary: string;
  precondition?: { eventId: string; etag: string };
  emailGuests: boolean;
}

export interface ApprovalPort {
  file(request: ApprovalRequest): Promise<{ id: string }>;
}

export type RunApproved = (request: ApprovalRequest, signal: AbortSignal) => Promise<CallOutcome>;

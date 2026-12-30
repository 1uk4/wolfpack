import { createGoogleBackend, GatewayError, type Requester, type ServiceConnection } from "@wolfpack/gateway";

export const GOOGLE_ORIGINS = ["https://gmail.googleapis.com", "https://www.googleapis.com"] as const;

interface GoogleServiceOptions {
  connectionId: string;
  token: string;
  requester: Requester;
  /** Aborted once the connection is disconnected, signed out or signed in again. */
  retired: AbortSignal;
}

/** Gmail and Calendar over Google's REST API, in the shape of a service connection. */
export function googleService({ connectionId, token, requester, retired }: GoogleServiceOptions): ServiceConnection {
  const { listTools, callTool } = createGoogleBackend({
    connectionId,
    // Only an approved request reads these, and without an approval port there is none.
    rules: { read: () => Promise.reject(new Error("approvals are not built")) },
    // Asked before every request, so the second one of an update is refused too.
    http: async (request) => {
      if (retired.aborted) throw new GatewayError("refused", "this service was disconnected or its sign-in replaced");
      return requester(request);
    },
    accessToken: async () => token,
  });
  return { listTools, callTool, close: async () => {} };
}

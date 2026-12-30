export interface GoogleRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  maxResponseBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface GoogleResponse {
  status: number;
  headers: unknown;
  body: string;
}

export type GoogleHttp = (request: GoogleRequest) => Promise<GoogleResponse>;

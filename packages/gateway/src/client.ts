import { Client, ProtocolError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { definitionHash } from "./definition-hash.js";
import { GatewayError } from "./errors.js";
import { guardedFetch } from "./guarded-fetch.js";
import type { Network } from "./network.js";
import { current, Operation } from "./operation.js";
import { redactor } from "./redact.js";
import { cap, textOf } from "./result.js";

export interface ServiceOptions {
  url: string;
  approvedPrivateOrigin?: string | undefined;
  key: string;
  keyHeader?: { name: string; prefix: string };
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxResultChars?: number;
  maxToolPages?: number;
  maxTools?: number;
  signal?: AbortSignal;
}

export interface ListedTool {
  name: string;
  definition: Record<string, unknown>;
  hash: string;
}

export type CallOutcome =
  | { status: "done"; text: string; isError: boolean; truncated: boolean }
  /** `not_sent`: nothing reached the service. `unknown`: it may have run. Neither is retried. */
  | { status: "not_sent" | "unknown"; error: GatewayError };

export interface ServiceConnection {
  listTools(options?: { signal?: AbortSignal }): Promise<ListedTool[]>;
  callTool(name: string, args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<CallOutcome>;
  close(): Promise<void>;
}

const toolPage = z.looseObject({ tools: z.array(z.looseObject({ name: z.string() })), nextCursor: z.string().optional() });
const toolResult = z.looseObject({
  content: z.array(z.unknown()).optional(),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const RESERVED_HEADER = /^(host|content-length|content-type|accept|accept-encoding|connection|transfer-encoding|mcp-.*)$/i;
const HEADER_VALUE = /^[\x20-\x7e]*$/;

function parse(options: ServiceOptions): URL {
  const invalid = (why: string) => new GatewayError("invalid_config", why);
  const url = URL.canParse(options.url) ? new URL(options.url) : undefined;
  if (!url || url.username || url.password) throw invalid("not a usable web address");
  const { name, prefix } = options.keyHeader ?? { name: "Authorization", prefix: "Bearer " };
  if (!HEADER_NAME.test(name) || RESERVED_HEADER.test(name)) throw invalid("that header cannot carry a key");
  if (options.key.length < 8 || !HEADER_VALUE.test(prefix + options.key)) throw invalid("the key is too short or has characters a header cannot hold");
  return url;
}

export async function connectServiceOn(network: Network, options: ServiceOptions): Promise<ServiceConnection> {
  const url = parse(options);
  const { key, timeoutMs = 30_000, maxResultChars = 50_000, maxToolPages = 20, maxTools = 1000 } = options;
  const redact = redactor(key);
  const fetch = guardedFetch(
    {
      url,
      approvedPrivateOrigin: options.approvedPrivateOrigin,
      keyHeader: { name: options.keyHeader?.name ?? "Authorization", value: (options.keyHeader?.prefix ?? "Bearer ") + key },
      maxResponseBytes: options.maxResponseBytes ?? 4 * 1024 * 1024,
    },
    network,
  );
  const silent = () => {};
  const client = new Client(
    { name: "mcp-gateway", version: "1" },
    // The library would otherwise write server text to the console, and answer requests for more input by sending the call again.
    { versionNegotiation: { mode: "auto" }, inputRequired: { autoFulfill: false }, logger: { debug: silent, warn: silent } },
  );
  const transport = new StreamableHTTPClientTransport(url, { fetch });

  async function run<T>(signal: AbortSignal | undefined, work: (request: { signal: AbortSignal; timeout: number }, op: Operation) => Promise<T>): Promise<T> {
    const op = new Operation(timeoutMs, signal);
    try {
      if (op.signal.aborted) throw new Error("aborted");
      // The library's own timer is set later than ours, so ours decides.
      return await current.run(op, () => work({ signal: op.signal, timeout: timeoutMs + 1000 }, op));
    } catch (error) {
      if (op.failure) throw new GatewayError(op.failure.kind, op.failure.message, op.callSent);
      if (error instanceof GatewayError) throw error;
      if (error instanceof ProtocolError) throw new ServiceReply(redact.text(error.message), op.callSent);
      throw new GatewayError("server_error", "the service's answer could not be used", op.callSent);
    } finally {
      op.end();
    }
  }

  await run(options.signal, (request) => client.connect(transport, request));

  return {
    listTools: ({ signal } = {}) =>
      run(signal, async (request) => {
        const tools: ListedTool[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < maxToolPages; page++) {
          const answer = await client.request({ method: "tools/list", params: cursor === undefined ? {} : { cursor } }, toolPage, request);
          if (tools.length + answer.tools.length > maxTools) throw new GatewayError("too_large", "the service lists too many tools");
          for (const raw of answer.tools)
            tools.push({ name: redact.text(raw.name), definition: redact.deep(raw) as Record<string, unknown>, hash: definitionHash(raw) });
          cursor = answer.nextCursor;
          if (cursor === undefined) return tools;
        }
        throw new GatewayError("too_large", "the service's tool list has too many pages");
      }),

    async callTool(name, args, { signal } = {}) {
      const done = (raw: string, isError: boolean): CallOutcome => ({ status: "done", isError, ...cap(redact.text(raw), maxResultChars) });
      try {
        const answer = await run(signal, (request) => client.request({ method: "tools/call", params: { name, arguments: args } }, toolResult, request));
        return done(textOf(redact.deep(answer) as typeof answer), answer.isError === true);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        if (error instanceof ServiceReply && error.sent) return done(error.message, true);
        return { status: error.sent ? "unknown" : "not_sent", error };
      }
    },

    async close() {
      await run(undefined, () => transport.terminateSession()).catch(silent);
      await client.close();
    },
  };
}

class ServiceReply extends GatewayError {
  constructor(message: string, sent: boolean) {
    super("server_error", message, sent);
  }
}

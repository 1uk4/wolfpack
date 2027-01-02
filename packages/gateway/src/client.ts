import { Client, ProtocolError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { definitionHash } from "./definition-hash.js";
import { GatewayError } from "./errors.js";
import { guardedFetch, HEADER_NAME } from "./guarded-fetch.js";
import type { Network } from "./network.js";
import { current, Operation } from "./operation.js";
import { redactor } from "./redact.js";
import { cap, textOf } from "./result.js";
import { decide, type DecisionInput, type Refusal } from "./rules.js";

export interface ServiceOptions {
  url: string;
  approvedPrivateOrigin?: string | undefined;
  key: string;
  keyHeader?: { name: string; prefix: string };
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxResponseValues?: number;
  /** All pages of one tool listing together. */
  maxListBytes?: number;
  maxResultChars?: number;
  maxToolPages?: number;
  maxTools?: number;
  /** Every JSON value of one tool listing. */
  maxListValues?: number;
  /** Lets the event loop run after so many tools of a listing are hashed and redacted. */
  yieldEveryTools?: number;
  signal?: AbortSignal;
  retired?: AbortSignal;
}

export interface ListedTool {
  name: string;
  definition: Record<string, unknown>;
  hash: string;
}

export interface ToolListing {
  tools: ListedTool[];
  dropped: { name: string; reason: "duplicate" | "too_deep" }[];
}

export type CallOutcome =
  | { status: "done"; text: string; isError: boolean; truncated: boolean }
  /**
   * `not_sent`: the service did not and will not run the call. `unknown`: it may have run. Neither is retried.
   * `refusal` is set when the rules did not allow the call.
   */
  | { status: "not_sent" | "unknown"; error: GatewayError; refusal?: Refusal };

export interface ServiceConnection {
  listTools(options?: { signal?: AbortSignal }): Promise<ToolListing>;
  /** Sends the call only if `decide` allows it for this tool. Never throws once the call may have been sent. */
  callTool(
    name: string,
    args: Record<string, unknown>,
    check: Omit<DecisionInput, "tool"> & { ask?: boolean },
    options?: { signal?: AbortSignal },
  ): Promise<CallOutcome>;
  /** Ends the session at the service, giving up on that when `signal` aborts. */
  close(options?: { signal?: AbortSignal }): Promise<void>;
}

const toolPage = z.looseObject({ tools: z.array(z.unknown()), nextCursor: z.string().optional() });
const toolResult = z.looseObject({
  content: z.array(z.unknown()).optional(),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

const MAX_ERROR_CHARS = 500;
const RESERVED_HEADER = /^(host|content-length|content-type|accept|accept-encoding|connection|transfer-encoding|mcp-.*)$/i;
const HEADER_VALUE = /^[\x20-\x7e]*$/;

/** Why a connection could never send this key in this header, if it could not. */
export function keyFault(header: string, prefix: string, key: string): "header" | "key" | undefined {
  if (!HEADER_NAME.test(header) || RESERVED_HEADER.test(header)) return "header";
  return key.length < 8 || !HEADER_VALUE.test(prefix + key) ? "key" : undefined;
}

function parse(options: ServiceOptions): URL {
  const invalid = (why: string) => new GatewayError("invalid_config", why);
  const url = URL.canParse(options.url) ? new URL(options.url) : undefined;
  if (!url || url.username || url.password) throw invalid("not a usable web address");
  const { name, prefix } = options.keyHeader ?? { name: "Authorization", prefix: "Bearer " };
  const fault = keyFault(name, prefix, options.key);
  if (fault === "header") throw invalid("that header cannot carry a key");
  if (fault) throw invalid("the key is too short or has characters a header cannot hold");
  return url;
}

function countsOver(value: unknown, max: number): boolean {
  if (max === Infinity) return false;
  const open = [value];
  for (let count = 0; open.length; count++) {
    if (count > max) return true;
    const next = open.pop();
    if (typeof next === "object" && next !== null) for (const child of Object.values(next)) open.push(child);
  }
  return false;
}

export async function connectServiceOn(network: Network, options: ServiceOptions): Promise<ServiceConnection> {
  const url = parse(options);
  const { key, timeoutMs = 30_000, maxResultChars = 50_000, maxToolPages = 20, maxTools = 1000, maxListBytes = 8 * 1024 * 1024 } = options;
  const { maxListValues = Infinity, yieldEveryTools = Infinity } = options;
  const redact = redactor(key);
  const fetch = guardedFetch(
    {
      url,
      approvedPrivateOrigin: options.approvedPrivateOrigin,
      keyHeader: { name: options.keyHeader?.name ?? "Authorization", value: (options.keyHeader?.prefix ?? "Bearer ") + key },
      maxResponseBytes: options.maxResponseBytes ?? 4 * 1024 * 1024,
      maxResponseValues: options.maxResponseValues,
      retired: options.retired,
    },
    network,
  );
  const silent = () => {};
  const client = new Client(
    { name: "mcp-gateway", version: "1" },
    // The library would otherwise write server text to the console, and answer requests for more input by sending the call again.
    { versionNegotiation: { mode: "auto" }, inputRequired: { autoFulfill: false }, logger: { debug: silent, warn: silent } },
  );
  const transport = new StreamableHTTPClientTransport(url, {
    fetch,
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 30_000, reconnectionDelayGrowFactor: 1.5 },
  });

  async function run<T>(
    signal: AbortSignal | undefined,
    work: (request: { signal: AbortSignal; timeout: number }) => Promise<T>,
    { maxBytes, isCall = false }: { maxBytes?: number; isCall?: boolean } = {},
  ): Promise<T> {
    const op = new Operation(timeoutMs, signal, maxBytes);
    try {
      if (op.signal.aborted) throw new Error("aborted");
      const failed = new Promise<never>((_, reject) => op.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      // The library's own timer is set later than ours, so ours decides.
      const answer = await Promise.race([current.run(op, () => work({ signal: op.signal, timeout: timeoutMs + 1000 })), failed]);
      if (isCall && !op.callSent) throw new GatewayError("server_error", "the service answered a call that was not sent");
      return answer;
    } catch (error) {
      if (op.failure) throw new GatewayError(op.failure.kind, op.failure.message, op.callSent && !op.callRefused);
      if (error instanceof GatewayError) throw error;
      if (error instanceof ProtocolError) {
        if (isCall) throw new ServiceReply(cap(redact.text(error.message), MAX_ERROR_CHARS), op.callSent);
        throw new GatewayError("server_error", "the service answered with an error");
      }
      throw new GatewayError("server_error", "the service's answer could not be used", op.callSent);
    } finally {
      op.end();
    }
  }

  /** Drops a tool that cannot be hashed, and every tool sharing a name: both then read as missing. */
  async function usable(listed: unknown[]): Promise<ToolListing> {
    if (countsOver(listed, maxListValues)) throw new GatewayError("too_large", "the service's tool list has too many values");
    const names = new Map<string, number>();
    const tools: ListedTool[] = [];
    const tooDeep: string[] = [];
    for (const [index, raw] of listed.entries()) {
      if (index && index % yieldEveryTools === 0) await new Promise((resume) => setImmediate(resume));
      const given = (raw as { name?: unknown } | null)?.name;
      if (typeof given !== "string") throw new GatewayError("server_error", "the service's answer could not be used");
      const name = redact.text(given);
      names.set(name, (names.get(name) ?? 0) + 1);
      try {
        tools.push({ name, hash: definitionHash(raw), definition: redact.deep(raw) as Record<string, unknown> });
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        tooDeep.push(name);
      }
    }
    const once = (name: string) => names.get(name) === 1;
    return {
      tools: tools.filter((tool) => once(tool.name)),
      dropped: [
        // One entry for each tool left out, so that they can be counted.
        ...[...names].flatMap(([name, times]) => (times > 1 ? Array.from({ length: times }, () => ({ name, reason: "duplicate" as const })) : [])),
        ...tooDeep.filter(once).map((name) => ({ name, reason: "too_deep" as const })),
      ],
    };
  }

  await run(options.signal, (request) => client.connect(transport, request));

  return {
    listTools: ({ signal } = {}) =>
      run(
        signal,
        async (request) => {
          const listed: unknown[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < maxToolPages; page++) {
            const answer = await client.request({ method: "tools/list", params: cursor === undefined ? {} : { cursor } }, toolPage, request);
            if (listed.length + answer.tools.length > maxTools) throw new GatewayError("too_large", "the service lists too many tools");
            listed.push(...answer.tools);
            cursor = answer.nextCursor;
            if (cursor === undefined) return usable(listed);
          }
          throw new GatewayError("too_large", "the service's tool list has too many pages");
        },
        { maxBytes: maxListBytes },
      ),

    async callTool(name, args, check, { signal } = {}) {
      const decision = decide({ ...check, tool: name });
      if (!decision.allowed) return { status: "not_sent", refusal: decision.reason, error: new GatewayError("refused", "the rules do not allow this call") };
      const done = (raw: string, isError: boolean): CallOutcome => ({ status: "done", isError, ...cap(redact.text(raw), maxResultChars) });
      try {
        const answer = await run(signal, (request) => client.request({ method: "tools/call", params: { name, arguments: args } }, toolResult, request), {
          isCall: true,
        });
        try {
          return done(textOf(redact.deep(answer) as typeof answer), answer.isError === true);
        } catch {
          throw new GatewayError("server_error", "the service's answer could not be used", true);
        }
      } catch (error) {
        if (error instanceof ServiceReply && error.sent) return { status: "done", isError: true, text: error.message, truncated: error.truncated };
        if (error instanceof GatewayError) return { status: error.sent ? "unknown" : "not_sent", error };
        // Anything unexpected: claim no more than that the call may have run.
        return { status: "unknown", error: new GatewayError("server_error", "the service's answer could not be used", true) };
      }
    },

    async close({ signal } = {}) {
      await run(signal, () => transport.terminateSession()).catch(silent);
      await client.close();
    },
  };
}

class ServiceReply extends GatewayError {
  readonly truncated: boolean;
  constructor({ text, truncated }: { text: string; truncated: boolean }, sent: boolean) {
    super("server_error", `the service said: ${text}`, sent);
    this.truncated = truncated;
  }
}

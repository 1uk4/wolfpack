import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { classifyAddress } from "./addresses.js";
import { GatewayError } from "./errors.js";
import type { Address, Network } from "./network.js";
import { current, Operation } from "./operation.js";

export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const CONNECT_TIMEOUT_MS = 10_000;
/** Answers to requests the service makes of us; each one opens a connection. */
const MAX_REPLIES = 3;

const family = (address: string) => (isIP(address) === 4 ? "ipv4" : "ipv6");

function listedAddresses(op: Operation, network: Network): string[] {
  try {
    return network.localAddresses();
  } catch {
    throw op.fail("unreachable", "nothing was sent: this machine's own network addresses could not be read, so the service's address could not be checked");
  }
}

function ownAddresses(op: Operation, network: Network): BlockList {
  const own = new BlockList();
  for (const entry of listedAddresses(op, network)) {
    const address = entry.split("%")[0] ?? "";
    if (isIP(address)) own.addAddress(address, family(address));
  }
  return own;
}

export interface FetchPolicy {
  url: URL;
  approvedPrivateOrigin: string | undefined;
  keyHeader: { name: string; value: string };
  maxResponseBytes: number;
  /** Of one answer, counted before it is parsed. */
  maxResponseValues?: number | undefined;
  /** Once aborted, no request that has not left yet is sent. Ones already sent carry on. */
  retired?: AbortSignal | undefined;
}

async function checkedAddresses(op: Operation, url: URL, approvedPrivateOrigin: string | undefined, network: Network): Promise<Address[]> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const approved = approvedPrivateOrigin === url.origin;
  const badScheme = () => op.fail("refused_address", "only https is allowed, or plain http to an approved private service");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw badScheme();
  const literal = isIP(host);
  const addresses = literal
    ? [{ address: host, family: literal }]
    : await abortable(op.wire, network.resolve(host)).catch(() => {
        throw op.fail("unreachable", "the service's name could not be resolved");
      });
  if (addresses.length === 0) throw op.fail("unreachable", "the service's name has no address");
  const own = ownAddresses(op, network);
  const classes = addresses.map(({ address }) => {
    const found = classifyAddress(address);
    if (found === "forbidden") throw op.fail("refused_address", "the service's address is never allowed");
    if (own.check(address, family(address))) throw op.fail("refused_address", "the service's address belongs to this machine");
    return found;
  });
  if (!approved) {
    if (classes.every((c) => c === "private")) throw op.fail("private_network", "the service is on a private network that was not approved");
    if (classes.includes("private")) throw op.fail("refused_address", "the service's name has both private and public addresses");
    if (url.protocol === "http:") throw badScheme();
  }
  if (url.protocol === "http:" && classes.includes("public")) throw op.fail("refused_address", "plain http would send the key over a public network");
  return addresses;
}

function abortable<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    promise.then(resolve, reject);
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

interface Attempt {
  response?: http.IncomingMessage;
  connected: boolean;
}

function send(
  op: Operation,
  url: URL,
  address: string,
  ca: string | undefined,
  init: RequestInit,
  headers: Record<string, string>,
  isCall: boolean,
  retired: AbortSignal | undefined,
): Promise<Attempt> {
  return new Promise((resolve) => {
    const secure = url.protocol === "https:";
    const name = url.hostname.replace(/^\[|\]$/g, "");
    const request = (secure ? https : http).request({
      host: address,
      port: url.port || (secure ? 443 : 80),
      path: url.pathname + url.search,
      method: init.method ?? "GET",
      headers: { ...headers, host: url.host, "accept-encoding": "identity" },
      // The certificate is checked against the service's name, not the address.
      ...(secure && !isIP(name) ? { servername: name } : {}),
      // Explicit, so that NODE_TLS_REJECT_UNAUTHORIZED cannot turn the check off.
      rejectUnauthorized: true,
      ...(ca === undefined ? {} : { ca }),
      agent: false,
      signal: op.wire,
    });
    let connected = false;
    // Bytes wait in the socket until it connects, so a key retired meanwhile must still stop them.
    const retire = () => request.destroy(new Error("retired"));
    retired?.addEventListener("abort", retire, { once: true });
    request.once("close", () => retired?.removeEventListener("abort", retire));
    const connectTimer = setTimeout(() => request.destroy(new Error("connect timeout")), CONNECT_TIMEOUT_MS);
    request.on("socket", (socket) =>
      socket.once(secure ? "secureConnect" : "connect", () => {
        clearTimeout(connectTimer);
        connected = true;
        retired?.removeEventListener("abort", retire);
        if (isCall) op.callSent = true;
      }),
    );
    request.on("response", (response) => resolve({ response, connected }));
    // A 101 answer brings neither a response nor an error, only a close.
    for (const ended of ["error", "close"])
      request.on(ended, () => {
        clearTimeout(connectTimer);
        resolve({ connected });
      });
    request.end(typeof init.body === "string" ? init.body : undefined);
  });
}

async function exchange(
  op: Operation,
  url: URL,
  approvedPrivateOrigin: string | undefined,
  network: Network,
  init: RequestInit,
  headers: Record<string, string>,
  isCall: boolean,
  retired?: AbortSignal,
) {
  let response: http.IncomingMessage | undefined;
  for (const { address } of await checkedAddresses(op, url, approvedPrivateOrigin, network)) {
    if (op.wire.aborted) break;
    // No await between this check and the request.
    if (retired?.aborted) throw op.fail("refused", "the key is no longer in use");
    const attempt = await send(op, url, network.dial(address), network.ca, init, headers, isCall, retired);
    response = attempt.response;
    // Another address is only safe while nothing has been sent.
    if (response || attempt.connected) break;
  }
  if (!response) throw op.fail("unreachable", "the service could not be reached");

  const answered = response;
  const status = answered.statusCode ?? 0;
  const refuse = (...failure: Parameters<Operation["fail"]>) => {
    answered.destroy();
    return op.fail(...failure);
  };
  if (status >= 300 && status < 400) throw refuse("redirect", "the service answered with a redirect, which is not followed");
  return { response: answered, status, refuse };
}

function refuseCompressed({ response, refuse }: Awaited<ReturnType<typeof exchange>>): void {
  if ((response.headers["content-encoding"] ?? "identity") !== "identity") throw refuse("server_error", "the service compressed its answer unasked");
}

function headersOf(response: http.IncomingMessage): Headers {
  const headers = new Headers();
  for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i] ?? "", response.rawHeaders[i + 1] ?? "");
  return headers;
}

/** Counts commas and opening brackets outside strings: about one for each JSON value. */
function valueCounter() {
  let count = 0;
  let inString = false;
  let escaped = false;
  return (chunk: Buffer) => {
    for (const byte of chunk) {
      // No JSON string holds LF or CR, and either ends an event stream's line: a stray quote counts for one line only.
      if (byte === 10 || byte === 13) inString = escaped = false;
      else if (escaped) escaped = false;
      else if (inString) {
        if (byte === 92) escaped = true;
        else if (byte === 34) inString = false;
      } else if (byte === 34) inString = true;
      else if (byte === 44 || byte === 91 || byte === 123) count++;
    }
    return count;
  };
}

async function* cappedChunks(op: Operation, response: http.IncomingMessage, max: number, maxValues = Infinity) {
  let size = 0;
  const values = maxValues === Infinity ? undefined : valueCounter();
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      op.bytes += chunk.byteLength;
      if (size > max || op.bytes > op.maxBytes) throw op.fail("too_large", "the service's answer is too large");
      if (values && values(chunk) > maxValues) throw op.fail("too_large", "the service's answer has too many values");
      yield chunk;
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw op.fail("unreachable", "the connection broke while the service was answering");
  }
}

function messagesIn(body: RequestInit["body"]): { method?: unknown; id?: unknown }[] {
  if (typeof body !== "string") return [];
  return [JSON.parse(body) as unknown].flat().map((m) => (m ?? {}) as { method?: unknown; id?: unknown });
}

export function guardedFetch(policy: FetchPolicy, network: Network) {
  return async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const op = current.getStore();
    if (!op) throw new GatewayError("server_error", "a request was made outside any operation");
    // No server-initiated stream: nothing here reads one, and it would outlive every limit.
    if (init.method === "GET") return new Response(null, { status: 405 });
    const url = new URL(input);
    if (url.origin !== policy.url.origin) throw op.fail("refused_address", "refused a request to another origin");
    const messages = messagesIn(init.body);
    const isCall = messages.some((m) => m.method === "tools/call");
    const awaitsAnswer = messages.some((m) => m.method !== undefined && m.id !== undefined);
    // Refused without failing the operation: the call it is waiting on is still good.
    if (messages.some((m) => m.method === undefined) && op.repliesSent++ >= MAX_REPLIES) throw new Error("too many replies");
    if (isCall && op.callAttempts++ > 0) throw op.fail("server_error", "the service asked for the call to be sent again");

    const headers = Object.fromEntries(new Headers(init.headers));
    headers[policy.keyHeader.name.toLowerCase()] = policy.keyHeader.value;

    const answer = await exchange(op, url, policy.approvedPrivateOrigin, network, init, headers, isCall, policy.retired);
    const { response, status, refuse } = answer;
    if (status === 401) {
      if (isCall) op.callRefused = true;
      throw refuse("wrong_key", isCall ? "the service rejected the key and did not run the call" : "the service rejected the key");
    }
    if (status === 403) throw refuse("forbidden", "the service does not allow this with this key");
    if (status === 404 && headers["mcp-session-id"]) throw refuse("session_lost", "the service no longer knows this session");
    if (status >= 500) throw refuse("server_error", `the service failed (HTTP ${status})`);
    refuseCompressed(answer);

    // Nothing reads a body that answers no request, and waiting for one would hold the connection.
    const empty = status === 202 || status === 204 || status === 205 || (!awaitsAnswer && status < 300);
    if (empty) response.destroy();
    try {
      const body = empty
        ? null
        : (Readable.toWeb(Readable.from(cappedChunks(op, response, policy.maxResponseBytes, policy.maxResponseValues))) as ReadableStream<Uint8Array>);
      return new Response(body, { status, headers: headersOf(response) });
    } catch {
      throw refuse("server_error", "the service's answer could not be used");
    }
  };
}

export interface RequesterOptions {
  /** Exact origins that may be asked. Listing one does not allow it a private address. */
  allowedOrigins: readonly string[];
  approvedPrivateOrigin?: string | undefined;
}

export interface GuardedRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string | URL;
  headers?: Record<string, string>;
  body?: string;
  maxResponseBytes: number;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface GuardedResponse {
  status: number;
  headers: Headers;
  body: string;
}

/** 4xx and 5xx are answers, not failures. */
export type Requester = (request: GuardedRequest) => Promise<GuardedResponse>;

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const OWN_HEADERS = new Set(["host", "accept-encoding", "connection", "content-length", "transfer-encoding", "upgrade", "te", "trailer", "expect"]);
const SENDABLE_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

function checkedRequest(request: GuardedRequest, allowed: ReadonlySet<string>) {
  const invalid = (why: string) => new GatewayError("invalid_config", why);
  const { method, body, maxResponseBytes, timeoutMs } = request;
  if (!METHODS.has(method)) throw invalid("that method is not allowed");
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 0) throw invalid("the size limit is not a whole number of bytes");
  if (!(timeoutMs > 0 && timeoutMs < 2 ** 31)) throw invalid("the time limit is not usable");
  if (!URL.canParse(request.url)) throw invalid("not a usable web address");
  const url = new URL(request.url);
  if (url.username || url.password) throw invalid("a web address may not carry credentials");
  if (!allowed.has(url.origin)) throw new GatewayError("refused_address", "refused a request to an origin that is not allowed");
  const headers: Record<string, string> = {};
  for (const [given, value] of Object.entries(request.headers ?? {})) {
    if (!HEADER_NAME.test(given)) throw invalid("a header name is not usable");
    const name = given.toLowerCase();
    if (OWN_HEADERS.has(name)) throw invalid(`the ${name} header cannot be set by the caller`);
    if (Object.hasOwn(headers, name)) throw invalid("a header is given twice");
    if (!SENDABLE_VALUE.test(value)) throw invalid("a header value has characters a header cannot hold");
    headers[name] = value;
  }
  if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
  return { url, headers };
}

export function guardedRequesterOn(network: Network, { allowedOrigins, approvedPrivateOrigin }: RequesterOptions): Requester {
  const allowed = new Set(allowedOrigins);
  if (approvedPrivateOrigin !== undefined) allowed.add(approvedPrivateOrigin);
  for (const origin of allowed)
    if (!/^https?:/.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin)
      throw new GatewayError("invalid_config", "an allowed origin is not written as an exact origin");
  return async (request) => {
    const { url, headers } = checkedRequest(request, allowed);
    const { method, body, maxResponseBytes, timeoutMs, signal } = request;
    const op = new Operation(timeoutMs, signal);
    try {
      const init = { method, ...(body === undefined ? {} : { body }) };
      const answer = await exchange(op, url, approvedPrivateOrigin, network, init, headers, true);
      refuseCompressed(answer);
      const chunks: Buffer[] = [];
      for await (const chunk of cappedChunks(op, answer.response, maxResponseBytes)) chunks.push(chunk);
      // An abort can end the stream early without an error.
      if (op.failure) throw new Error("failed");
      return { status: answer.status, headers: headersOf(answer.response), body: Buffer.concat(chunks).toString("utf8") };
    } catch (error) {
      if (op.failure) throw new GatewayError(op.failure.kind, op.failure.message, op.callSent);
      if (error instanceof GatewayError) throw error;
      throw new GatewayError("server_error", "the service's answer could not be used", op.callSent);
    } finally {
      op.end();
    }
  };
}

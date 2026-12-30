import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { classifyAddress } from "./addresses.js";
import { GatewayError } from "./errors.js";
import type { Address, Network } from "./network.js";
import { current, type Operation } from "./operation.js";

const CONNECT_TIMEOUT_MS = 10_000;
/** Answers to requests the service makes of us; each one opens a connection. */
const MAX_REPLIES = 3;

const family = (address: string) => (isIP(address) === 4 ? "ipv4" : "ipv6");

function ownAddresses(network: Network): BlockList {
  const own = new BlockList();
  for (const entry of network.localAddresses()) {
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
  /** Once aborted, no request that has not left yet is sent. Ones already sent carry on. */
  retired?: AbortSignal | undefined;
}

async function checkedAddresses(op: Operation, policy: FetchPolicy, network: Network): Promise<Address[]> {
  const { url } = policy;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const approved = policy.approvedPrivateOrigin === url.origin;
  const badScheme = () => op.fail("refused_address", "only https is allowed, or plain http to an approved private service");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw badScheme();
  const literal = isIP(host);
  const addresses = literal
    ? [{ address: host, family: literal }]
    : await abortable(op.wire, network.resolve(host)).catch(() => {
        throw op.fail("unreachable", "the service's name could not be resolved");
      });
  if (addresses.length === 0) throw op.fail("unreachable", "the service's name has no address");
  const own = ownAddresses(network);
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

function cappedBody(op: Operation, response: http.IncomingMessage, max: number): ReadableStream<Uint8Array> {
  let size = 0;
  async function* read() {
    try {
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.byteLength;
        op.bytes += chunk.byteLength;
        if (size > max || op.bytes > op.maxBytes) throw op.fail("too_large", "the service's answer is too large");
        yield chunk;
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw op.fail("unreachable", "the connection broke while the service was answering");
    }
  }
  return Readable.toWeb(Readable.from(read())) as ReadableStream<Uint8Array>;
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

    let response: http.IncomingMessage | undefined;
    for (const { address } of await checkedAddresses(op, policy, network)) {
      if (op.wire.aborted) break;
      // No await between this check and the request.
      if (policy.retired?.aborted) throw op.fail("refused", "the key is no longer in use");
      const attempt = await send(op, url, network.dial(address), network.ca, init, headers, isCall, policy.retired);
      response = attempt.response;
      // Another address is only safe while nothing has been sent.
      if (response || attempt.connected) break;
    }
    if (!response) throw op.fail("unreachable", "the service could not be reached");

    const status = response.statusCode ?? 0;
    const refuse = (...failure: Parameters<Operation["fail"]>) => {
      response.destroy();
      return op.fail(...failure);
    };
    if (status >= 300 && status < 400) throw refuse("redirect", "the service answered with a redirect, which is not followed");
    if (status === 401) throw refuse("wrong_key", "the service rejected the key");
    if (status === 403) throw refuse("forbidden", "the service does not allow this with this key");
    if (status === 404 && headers["mcp-session-id"]) throw refuse("session_lost", "the service no longer knows this session");
    if (status >= 500) throw refuse("server_error", `the service failed (HTTP ${status})`);
    if ((response.headers["content-encoding"] ?? "identity") !== "identity") throw refuse("server_error", "the service compressed its answer unasked");

    // Nothing reads a body that answers no request, and waiting for one would hold the connection.
    const empty = status === 202 || status === 204 || status === 205 || (!awaitsAnswer && status < 300);
    if (empty) response.destroy();
    try {
      const answer = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) answer.append(response.rawHeaders[i] ?? "", response.rawHeaders[i + 1] ?? "");
      return new Response(empty ? null : cappedBody(op, response, policy.maxResponseBytes), { status, headers: answer });
    } catch {
      throw refuse("server_error", "the service's answer could not be used");
    }
  };
}

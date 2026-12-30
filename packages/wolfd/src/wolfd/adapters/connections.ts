import { createV1Client } from "@wolfpack/client";
import { connectionSealContext, generateMachineKeyPair, googleClientSealContext, signInSealContext, unseal } from "@wolfpack/client/runtime";
import type { ConnectionsHub, SealPort } from "../ports/connections.js";
import type { HubTarget } from "../ports/hub.js";

export const seal: SealPort = { connectionSealContext, generateMachineKeyPair, googleClientSealContext, signInSealContext, unseal };

/** The client gives up on a slow answer only until its headers arrive, and reads a body of any size. */
function bounded(timeoutMs: number, maxBytes: number): typeof fetch {
  return async (input, init) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const res = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
    if (!res.body) return res;
    let size = 0;
    const cap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        size += chunk.byteLength;
        if (size > maxBytes) out.error(new Error("the hub's answer is too large"));
        else out.enqueue(chunk);
      },
    });
    return new Response(res.body.pipeThrough(cap), { status: res.status, headers: res.headers });
  };
}

export function connectionsHub(target: HubTarget, name: string, limits: { timeoutMs?: number; maxBytes?: number } = {}): ConnectionsHub {
  const api = createV1Client({
    baseUrl: target.url.replace(/\/$/, ""),
    token: target.token,
    client: "wolfd/1.0.0",
    fetch: bounded(limits.timeoutMs ?? 20_000, limits.maxBytes ?? 16 * 1024 * 1024),
  }).connections;
  return {
    registerKey: (publicKey) => api.registerKey({ path: { name }, body: { publicKey } }),
    // `google=1`: this wolfd understands Google changes.
    changes: () => api.changes({ path: { name }, query: { google: "1" } }),
    rules: () => api.rules({ path: { name }, query: { google: "1" } }),
    ack: (changeId, body) => api.ackChange({ path: { name, changeId }, body }),
    reportStatus: (id, body) => api.reportStatus({ path: { name, id }, body }),
    publishCatalogue: (id, body) => api.publishCatalogue({ path: { name, id }, body }),
  };
}

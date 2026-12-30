import { createV1Client } from "@wolfpack/client";
import { connectionSealContext, generateMachineKeyPair, unseal } from "@wolfpack/client/runtime";
import type { ConnectionsHub, SealPort } from "../ports/connections.js";
import type { HubTarget } from "../ports/hub.js";

export const seal: SealPort = { connectionSealContext, generateMachineKeyPair, unseal };

export function connectionsHub(target: HubTarget, name: string): ConnectionsHub {
  const api = createV1Client({ baseUrl: target.url.replace(/\/$/, ""), token: target.token, client: "wolfd/1.0.0" }).connections;
  return {
    registerKey: (publicKey) => api.registerKey({ path: { name }, body: { publicKey } }),
    changes: async () => ({ changes: (await api.changes({ path: { name } })).changes.filter((c) => c.kind === "key" || c.kind === "disconnect") }),
    rules: () => api.rules({ path: { name } }),
    ack: (changeId, body) => api.ackChange({ path: { name, changeId }, body }),
    reportStatus: (id, body) => api.reportStatus({ path: { name, id }, body }),
    publishCatalogue: (id, body) => api.publishCatalogue({ path: { name, id }, body }),
  };
}

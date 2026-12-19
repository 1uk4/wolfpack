/** Guard for wolfd's V1 name table: no stale rows, and every row reaches its handler instead of the dispatcher's 404/405. */
import { afterEach, describe, expect, it } from "vitest";
import { V1_ROUTE_KEYS } from "@wolfpack/protocol";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";
import { WOLFD_ROUTE_NAMES } from "./route-names.js";

const servers: WolfServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe("wolfd route-names", () => {
  it("has a row only for a route V1_ROUTES defines, each naming its own handler", () => {
    const keys = new Set(V1_ROUTE_KEYS);
    expect(Object.keys(WOLFD_ROUTE_NAMES).filter((k) => !keys.has(k))).toEqual([]);
    const names = Object.values(WOLFD_ROUTE_NAMES);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("dispatches every row to its handler: a request for a wolf it does not run gets the handler's answer, never `no route` or a wrong-method 400", async () => {
    const server = new WolfServer({ name: "w", conversation: new ScriptedEngine() });
    servers.push(server);
    await server.attach();
    const url = await server.listen();
    const unrouted: string[] = [];
    for (const key of Object.keys(WOLFD_ROUTE_NAMES)) {
      const [method, path] = key.split(" ") as [string, string];
      // Another wolf's name and thread: every handler refuses it before doing anything.
      const concrete = path.replace(/:(\w+)/g, (_, k: string) => (k === "name" ? "nobody" : k === "id" ? "nobody%2Fx" : `p-${k}`));
      const ac = new AbortController();
      const res = await fetch(url + concrete, { method, signal: ac.signal, ...(method === "GET" || method === "DELETE" ? {} : { headers: { "Content-Type": "application/json" }, body: "{}" }) });
      const text = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
      ac.abort();
      if (/no route|not allowed/.test(text)) unrouted.push(`${key}: ${res.status} ${text}`);
    }
    expect(unrouted).toEqual([]);
  });
});

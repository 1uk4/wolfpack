/**
 * Pins the hub route table before server.ts becomes a router: which V1_ROUTES the hub handles itself, and what each route answers to every
 * token kind (matching, public flags, auth-before-404, the scope gate). Handler answers (400/409/5xx, 2xx) are one class: the bodies vary.
 * Regenerate the snapshot with UPDATE_ROUTE_TABLE=1 after an intended routing change.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { V1_ROUTES, type PackFile } from "@wolfpack/protocol";
import { tokensFile } from "./ports/layout.js";
import { writePack } from "./ports/pack-file.js";
import { HUB_ROUTE_NAMES } from "./server/route-names.js";
import { createHubServer, type HubServer } from "./server.js";
import { AUTH_ROUTE_NAMES } from "./server/routes/auth.js";
import { EVENTS_ROUTE_NAMES } from "./server/routes/events.js";
import { PACK_SKILLS_ROUTE_NAMES } from "./server/routes/pack-skills.js";
import { WORKSPACES_ROUTE_NAMES } from "./server/routes/workspaces.js";
import { WORK_ROUTE_NAMES } from "./server/routes/work.js";
import { APPROVALS_ROUTE_NAMES } from "./server/routes/approvals.js";
import { MESSAGE_ROUTE_NAMES } from "./server/routes/messages.js";
import { GRADUATION_ROUTE_NAMES } from "./server/routes/graduation.js";
import { LOOPS_ROUTE_NAMES } from "./server/routes/loops.js";
import { LOOP_RUN_ROUTE_NAMES } from "./server/routes/loop-runs.js";
import { WORK_OBSERVATIONS_ROUTE_NAMES } from "./server/routes/work-observations.js";
import { PACK_ROUTE_NAMES } from "./server/routes/pack.js";
import { CONNECTION_ROUTE_NAMES } from "./server/routes/connections.js";
import { GOOGLE_CLIENT_ROUTE_NAMES } from "./server/routes/google-client.js";
import { RELAY_ROUTE_NAMES } from "./server/routes/relay.js";
import { UPDATES_ROUTE_NAMES } from "./server/routes/updates.js";
import { SETTINGS_ROUTE_NAMES } from "./server/routes/settings.js";
import { PUSH_ROUTE_NAMES } from "./server/routes/push/push.js";
import { ACTIVITY_ROUTE_NAMES } from "./server/routes/activity.js";
import { REBUILD_ROUTE_NAMES } from "./server/routes/rebuild.js";
import { KB_GRAPH_ROUTE_NAMES } from "./server/routes/kb-graph.js";
import { CONTRIBUTIONS_ROUTE_NAMES } from "./server/routes/contributions.js";
import { KB_ROUTE_NAMES } from "./server/routes/kb.js";
import { SEND_KEY_ROUTE_NAMES } from "./server/routes/send-keys.js";
import { HELPER_ROUTE_NAMES } from "./server/helper-routes.js";
import { seedFixture } from "./testing/fixture.js";
import { OP, seedTokens, workerHeaders } from "./testing/tokens.js";

const SNAPSHOT = fileURLToPath(new URL("./route-table.snapshot.json", import.meta.url));
const SERVER_SRC = fileURLToPath(new URL("./server.ts", import.meta.url));

const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
const entry = (r: { method: string; path: string }) => HUB_ROUTE_NAMES[key(r) as keyof typeof HUB_ROUTE_NAMES];

// /healthz is answered before matching, so it has no HUB_ROUTE_NAMES entry.
const MATCHED = V1_ROUTES.filter((r) => key(r) !== "GET /healthz");

describe("route table (static)", () => {
  it("names every V1_ROUTES entry once, hub and relay names partition it, and a route module registers each hub name once", () => {
    const missing = MATCHED.filter((r) => !entry(r)).map(key);
    expect(missing).toEqual([]);
    const hubNames = MATCHED.filter((r) => entry(r)?.hub).map((r) => entry(r)!.name);
    const relayNames = MATCHED.filter((r) => entry(r) && !entry(r)!.hub).map((r) => entry(r)!.name);
    expect(hubNames.length + relayNames.length).toBe(MATCHED.length);
    expect(hubNames.filter((n) => relayNames.includes(n))).toEqual([]);
    // Handled = registered in the router by one route module (the route tables are read, not scanned).
    const registered: string[] = [
      ...AUTH_ROUTE_NAMES,
      ...PACK_ROUTE_NAMES,
      ...CONNECTION_ROUTE_NAMES,
      ...GOOGLE_CLIENT_ROUTE_NAMES,
      ...EVENTS_ROUTE_NAMES,
      ...WORKSPACES_ROUTE_NAMES,
      ...PACK_SKILLS_ROUTE_NAMES,
      ...WORK_ROUTE_NAMES,
      ...APPROVALS_ROUTE_NAMES,
      ...MESSAGE_ROUTE_NAMES,
      ...SEND_KEY_ROUTE_NAMES,
      ...HELPER_ROUTE_NAMES,
      ...GRADUATION_ROUTE_NAMES,
      ...WORK_OBSERVATIONS_ROUTE_NAMES,
      ...LOOP_RUN_ROUTE_NAMES,
      ...LOOPS_ROUTE_NAMES,
      ...KB_ROUTE_NAMES,
      ...CONTRIBUTIONS_ROUTE_NAMES,
      ...KB_GRAPH_ROUTE_NAMES,
      ...REBUILD_ROUTE_NAMES,
      ...ACTIVITY_ROUTE_NAMES,
      ...SETTINGS_ROUTE_NAMES,
      ...PUSH_ROUTE_NAMES,
      ...UPDATES_ROUTE_NAMES,
      ...RELAY_ROUTE_NAMES,
    ];
    expect(registered.filter((n, i) => registered.indexOf(n) !== i)).toEqual([]); // no name in two modules (register() would throw at boot too)
    expect(readFileSync(SERVER_SRC, "utf8")).not.toMatch(/legacySwitch|switch \(m\.name\)/); // no route switch left beside the router
    const cases = new Set(registered);
    const hubSet = new Set(hubNames);
    // hub: true names with no route: answered in the relay fallback (`m.name === ...`), pinned here so a change shows.
    expect(hubNames.filter((n) => !cases.has(n))).toEqual(["hubMemoryStatus", "hubMemoryTopics"]);
    const relaySet = new Set(relayNames);
    // A hub: false name with a route: the hub answers it before relaying (merges its own data).
    expect([...cases].filter((c) => relaySet.has(c))).toEqual(["listWolves"]);
    expect(hubSet.size).toBe(hubNames.length);
  });
});

const wolf = (machine: string) => ({
  machine,
  status: "active" as const,
  budget: { mode: "none" as const },
  plugins: [] as string[],
  roles: { wolfpack: "contributor" as const },
});
const pack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { "demo-mac": { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  wolves: { alpha: wolf("demo-mac") },
});

let dir = "";
let hub: HubServer | undefined;
afterEach(async () => {
  await hub?.close();
  hub = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const DETAIL = new Set([401, 403, 404, 405, 503]);

async function probe(base: string, r: { method: string; path: string }, headers: Record<string, string>): Promise<string> {
  const path = r.path.replace(/:[A-Za-z]+/g, "nope");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4000);
  try {
    const res = await fetch(base + path, {
      method: r.method,
      headers: { "Content-Type": "application/json", ...headers },
      signal: ac.signal,
      body: r.method === "GET" || r.method === "DELETE" ? undefined : "{}",
    });
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      ac.abort();
      return `${res.status} stream`;
    }
    const text = await res.text();
    if (!DETAIL.has(res.status)) return "handler";
    let code = "";
    try {
      const j = JSON.parse(text) as { error?: { code?: string }; code?: string };
      code = j.error?.code ?? j.code ?? "";
    } catch {
      /* not json */
    }
    return `${res.status} ${code}`.trim();
  } catch {
    return "aborted";
  } finally {
    clearTimeout(timer);
  }
}

function upgradeStatus(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      headers: { ...headers, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" },
    });
    req.on("response", (res) => (res.resume(), resolve(res.statusCode!)));
    req.on("upgrade", (_res, socket) => (socket.destroy(), resolve(101)));
    req.on("error", reject);
    req.end();
  });
}

describe("route table (behaviour)", () => {
  it("answers every V1_ROUTES entry the pinned way for no token, owner, browser, worker and a wolf-scoped token, and a send key", async () => {
    dir = mkdtempSync(join(tmpdir(), "hubd-routes-"));
    seedFixture(dir);
    await writePack(dir, pack(), { expectRevision: 0 });
    seedTokens(dir, ["demo-mac"]);
    const file = tokensFile(dir);
    const store = JSON.parse(readFileSync(file, "utf8")) as { tokens: unknown[] };
    store.tokens.push({
      id: "tok-test-browser",
      hash: createHash("sha256").update("test-browser-token").digest("hex"),
      label: "b",
      kind: "browser",
      owner: "owner",
      createdAt: new Date().toISOString(),
    });
    writeFileSync(file, JSON.stringify(store));
    let later = 0;
    hub = await createHubServer({ dataDir: dir, packId: "demo", now: () => Date.now() + later });

    const issued = await fetch(hub.url + "/v1/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...OP },
      body: JSON.stringify({ scope: "wolf:alpha@demo-mac", label: "t" }),
    });
    const scoped = ((await issued.json()) as { signedToken: string }).signedToken;
    const made = await fetch(hub.url + "/v1/send-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...OP },
      body: JSON.stringify({ wolf: "alpha", label: "t" }),
    });
    const sendKey = { Authorization: `Bearer ${((await made.json()) as { key: string }).key}` };
    const kinds: Record<string, Record<string, string>> = {
      none: {},
      sendKey,
      browser: { Authorization: "Bearer test-browser-token" },
      worker: workerHeaders("demo-mac"),
      wolfScoped: { Authorization: `Bearer ${scoped}` },
      owner: OP, // owner last: its writes must not change what the others see
    };
    const table: Record<string, Record<string, string>> = {};
    for (const r of [...V1_ROUTES].sort((a, b) => key(a).localeCompare(key(b)))) {
      const row: Record<string, string> = {};
      // Wrong helper tokens are limited per minute; the table pins what each credential gets, not the limit.
      if (r.path.startsWith("/v1/helper/")) later += 61_000;
      for (const [k, h] of Object.entries(kinds)) row[k] = await probe(hub.url, r, h);
      table[key(r)] = row;
    }
    const open = new Set(["GET /healthz", "GET /pair", "GET /v1/install", "POST /v1/pair", "POST /v1/send", "POST /v1/helper/enrol"]);
    expect(Object.keys(table).filter((k) => !open.has(k) && !table[k]!.sendKey!.startsWith("401"))).toEqual([]);
    expect(table["POST /v1/send"]!.sendKey).toBe("handler");
    for (const path of ["/", "/v1/nope", "/v1/send/", "/v1/send-keys/x/y"])
      expect(await probe(hub.url, { method: "GET", path }, sendKey)).toBe("401 unauthenticated");
    expect(await upgradeStatus(hub.url + "/v1/link", sendKey)).toBe(401);
    if (process.env.UPDATE_ROUTE_TABLE) writeFileSync(SNAPSHOT, JSON.stringify(table, null, 2) + "\n");
    expect(table).toEqual(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
  }, 60_000);
});

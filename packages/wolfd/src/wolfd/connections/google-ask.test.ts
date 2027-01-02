import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "@wolfpack/engine/extension";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The built gateway, so that its errors are the same class as the ones wolfd checks for.
import { tokenKeeperOn } from "../../../../gateway/dist/oauth/renewal.js";
import { connectionsHub, seal, toolAsksHub } from "../adapters/connections.js";
import { fakeAskHub } from "./__fixtures__/ask-hub.js";
import { fakeGoogleApi, googleUrl, storedSignIn, TOKEN } from "./__fixtures__/google.js";
import { testOptions } from "./__fixtures__/options.js";
import { fakeService, signInState } from "./__fixtures__/service.js";
import { createAskFirst } from "./ask-first.js";
import { createConnections, createToolAskLedger, createToolAsks, type Connections } from "@wolfpack/connections";
import { createServiceToolsExtension } from "./tools.js";
import { denFolder } from "./den-folder.js";

const ID = "cn-g";
const GUESTS = ["bob@example.com", "carol@example.com"];
const invitation = { guests: GUESTS, eventId: "ev1" };

let den: string;
let hub: Awaited<ReturnType<typeof fakeAskHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let google: ReturnType<typeof fakeGoogleApi>;
let connections: Connections;
let told: string[];

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "google-ask-"));
  told = [];
  hub = await fakeAskHub();
  service = await fakeService();
  service.state.signIn = signInState();
  google = fakeGoogleApi();
  storedSignIn(den, ID, { url: googleUrl(), origin: service.origin, accessToken: TOKEN });
  connections = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
      seal,
      log: () => {},
      oauth: { tokenKeeper: (store) => tokenKeeperOn(service.network, store) },
      requester: (request) => google.requester(request),
    }),
  );
});

afterEach(async () => {
  await connections.stop();
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

const engine = createEngine;
function createEngine() {
  return createToolAsks({
    ledger: createToolAskLedger(denFolder(den)),
    wolf: "w1",
    hub: toolAsksHub({ url: hub.url, token: "t" }, "w1"),
    authorize: async (id, claim) => (await toolAsksHub({ url: hub.url, token: "t" }, "w1").claim(id, claim)).ask,
    withConnection: connections.withConnection,
    toolHash: connections.toolHash,
    runFor: connections.runFor,
    ready: connections.ready,
    threads: {
      said: (_thread, start, end) => told.some((t) => t.startsWith(start) && t.endsWith(end)),
      tell: async (_thread, text) => void told.push(text),
    },
    log: () => {},
  });
}

async function asked(mode: "allow" | "ask", tool: string, args: Record<string, unknown>) {
  hub.rules = { connections: [{ id: ID, service: "google", allow: [] }], blocks: [] };
  await connections.sync();
  const rule = { tool, hash: (await connections.toolHash(ID, tool, new AbortController().signal))! };
  const held = { id: ID, service: "google" as const, allow: mode === "allow" ? [rule] : [], ...(mode === "ask" ? { ask: [rule] } : {}) };
  hub.rules = { connections: [held], blocks: [] };
  const asks = engine();
  const extension = createServiceToolsExtension({
    wolf: "w1",
    services: connections,
    askFirst: createAskFirst({ den, asks, connections, log: () => {} }),
    hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
    homeConversationId: () => "1",
    compactions: async () => 0,
    log: () => {},
  });
  const conversation = { classify: async () => ({ kind: "root" }) };
  const context = { wolfDen: den, conversationId: 1, conversation, keepIfAborted: async () => {} } as unknown as ToolContext;
  const run = async (name: string, input: unknown) => JSON.stringify(await extension.tools!.find((t) => t.name === name)!.execute(input as never, context));
  await run("service_tools", { service: ID, tool });
  await extension.hooks!.afterResponse!({} as never, context as never);
  const said = await run("service_call", { service: ID, tool, args });
  return Object.assign(asks, { said });
}

const sync = async (asks: ReturnType<typeof createEngine>) => {
  await asks.sync();
  await asks.drain();
};
const writes = () => google.writes().map((r) => `${r.method} ${r.url.searchParams.get("sendUpdates")}`);

describe("a Google call that needs the owner", () => {
  it("files an invitation with every guest and writes it once, with mail to guests, after approval", async () => {
    const asks = await asked("ask", "invite_people", invitation);
    const [ask] = [...hub.asks.values()];
    expect(ask!.action).toMatchObject({ emailGuests: true, precondition: { eventId: "ev1", etag: '"1"' } });
    for (const guest of GUESTS) expect(ask!.action.summary).toContain(guest);
    expect(writes()).toEqual([]);
    hub.set("approved");
    await sync(engine());
    hub.set("approved");
    await sync(asks);
    await sync(engine());
    expect(writes()).toEqual(["PATCH all"]);
  });

  it("reports a lost answer as unknown and never sends the invitation again", async () => {
    const asks = await asked("ask", "invite_people", invitation);
    google.loseWrite = true;
    hub.set("approved");
    await sync(asks);
    await sync(engine());
    expect(hub.states()).toEqual(["unknown"]);
    expect(writes()).toEqual(["PATCH all"]);
  });

  it.each([
    ["the guest list", { argsJson: JSON.stringify({ eventId: "ev1", guests: ["mallory@example.com"] }) }],
    ["the event", { precondition: { eventId: "ev2", etag: '"1"' } }],
    ["the tool", { tool: "update_event" }],
    ["the connection", { connectionId: "cn-other" }],
    ["the summary", { summary: "Read an event." }],
    ["whether guests are mailed", { emailGuests: false }],
  ])("sends nothing when %s of the stored request was changed after filing", async (_what, change) => {
    const asks = await asked("ask", "invite_people", invitation);
    const [ask] = [...hub.asks.values()];
    ask!.action = { ...ask!.action, ...change };
    hub.set("approved");
    await sync(asks);
    expect(writes()).toEqual([]);
    expect(hub.states()).toEqual(["not_sent"]);
  });

  it("sends nothing when the event changed while the invitation waited", async () => {
    const asks = await asked("ask", "invite_people", invitation);
    google.putEvent({ id: "ev1", summary: "Moved" });
    hub.set("approved");
    await sync(asks);
    expect(writes()).toEqual([]);
    expect(told).toEqual([expect.stringContaining("changed")]);
  });

  it("asks before moving an event with guests although the tool is allowed", async () => {
    google.putEvent({ id: "ev1", attendees: [{ email: "carol@example.com" }] });
    const asks = await asked("allow", "update_event", { eventId: "ev1", title: "Moved" });
    expect(writes()).toEqual([]);
    hub.set("approved");
    await sync(asks);
    expect(writes()).toEqual(["PATCH none"]);
  });

  it.each([
    ["add_event", { title: "Focus", start: "2027-01-06", end: "2027-01-07" }, "POST none"],
    ["update_event", { eventId: "ev1", title: "Moved" }, "PATCH none"],
  ])("asks before %s when the owner set it to Ask first", async (tool, args, write) => {
    const asks = await asked("ask", tool, args);
    expect(writes()).toEqual([]);
    expect(hub.states()).toEqual(["pending"]);
    hub.set("approved");
    await sync(asks);
    expect(writes()).toEqual([write]);
  });
});

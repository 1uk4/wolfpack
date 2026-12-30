import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The built gateway, so that its errors are the same class as the ones wolfd checks for.
import { tokenKeeperOn } from "../../../../gateway/dist/oauth/renewal.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { fakeGoogleApi, googleUrl, storedSignIn, TOKEN } from "./__fixtures__/google.js";
import { fakeHub } from "./__fixtures__/hub.js";
import { fakeService, signInState, type SignInState } from "./__fixtures__/service.js";
import { createConnections, type Connections } from "./connections.js";
import { systemOAuth } from "./sign-ins.js";

const ID = "cn-g";
let den = "";
let hub: Awaited<ReturnType<typeof fakeHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let auth: SignInState;
let google: ReturnType<typeof fakeGoogleApi>;
let during: ((method: string) => Promise<void>) | undefined;
let running: Connections[] = [];

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "wolfd-google-"));
  hub = await fakeHub();
  service = await fakeService();
  auth = service.state.signIn = signInState();
  google = fakeGoogleApi();
  during = undefined;
  hub.rules = [{ id: ID, service: "other", allow: [] }];
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((c) => c.stop()));
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

async function wolfd(accessToken = TOKEN): Promise<Connections> {
  storedSignIn(den, ID, { url: googleUrl(), origin: service.origin, accessToken });
  const c = createConnections({
    den,
    wolf: "w1",
    hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
    seal,
    log: () => {},
    // Nothing here may reach the real network.
    connect: async () => Promise.reject(new Error("not an MCP service")),
    oauth: { ...systemOAuth, tokenKeeper: (store) => tokenKeeperOn(service.network, store) },
    requester: async (request) => {
      const answer = await google.requester(request);
      await during?.(request.method);
      return answer;
    },
  });
  running.push(c);
  await c.sync();
  return c;
}

async function call(c: Connections, name: string, args: Record<string, unknown>, allow = true) {
  const tool = (await c.tools(ID)).find((t) => t.name === name)!;
  return c.call(ID, name, args, { rule: { allow, definitionHash: tool.hash }, blocked: [] });
}

const move = { eventId: "ev1", start: "2027-01-06T10:00:00Z", end: "2027-01-06T11:00:00Z" };

describe("a Google connection's tools", () => {
  it("publishes the fixed tool list without a request to Google", async () => {
    const c = await wolfd();
    const names = (await c.tools(ID)).map((t) => t.name);
    expect(names).toContain("search_messages");
    expect(names).toContain("update_event");
    expect(names).not.toContain("send_message");
    expect(hub.catalogues.at(-1)!.tools.map((t) => t.name)).toEqual(names);
    expect(google.requests).toEqual([]);
  });

  it("sends one request for an allowed read", async () => {
    expect(await call(await wolfd(), "list_events", {})).toMatchObject({ status: "done", isError: false });
    expect(google.requests.map((r) => [r.method, r.url.origin])).toEqual([["GET", "https://www.googleapis.com"]]);
  });

  it("renews after a 401 and does not send the call again", async () => {
    const c = await wolfd("an-old-access-token");
    expect(await call(c, "list_events", {})).toMatchObject({ status: "not_sent", error: { kind: "wrong_key" } });
    expect(google.requests).toHaveLength(1);
    expect(auth.grants).toEqual(["refresh_token"]);
    expect(JSON.parse(readFileSync(join(den, "connections", "tokens", `${ID}.json`), "utf8")).tokens.accessToken).toBe("access-secret-1");
    expect(hub.statuses).toEqual([{ state: "connected" }]);
  });

  it("sends nothing for a tool that is switched off", async () => {
    expect(await call(await wolfd(), "list_events", {}, false)).toMatchObject({ status: "not_sent" });
    expect(google.requests).toEqual([]);
  });

  it.each(["disconnect", "sign_out"])("sends no second request of an update once a %s has run", async (kind) => {
    const c = await wolfd();
    during = async () => {
      during = undefined;
      hub.changes.push({ kind, connectionId: ID, changeId: "ch-off" });
      await c.sync();
    };
    expect(await call(c, "update_event", move)).toMatchObject({ status: "not_sent" });
    expect(google.requests.map((r) => r.method)).toEqual(["GET"]);
    await expect(c.tools(ID)).rejects.toThrow("not connected");
    expect(await c.call(ID, "list_events", {}, { rule: undefined, blocked: [] })).toMatchObject({ status: "not_sent" });
    expect(google.requests).toHaveLength(1);
  });
});

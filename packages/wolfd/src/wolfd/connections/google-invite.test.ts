import type { ApprovalRequest } from "@wolfpack/gateway";
import type { ConnectionRulesResponse } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { fakeGoogleApi, TOKEN } from "./__fixtures__/google.js";
import { googleService } from "@wolfpack/connections";

const ID = "cn-g";
const times = { start: "2027-01-06T10:00:00Z", end: "2027-01-06T11:00:00Z" };
const fresh = { guests: ["alice@example.com", "bob@example.com"], title: "Kickoff", ...times };
const existing = { guests: ["bob@example.com"], eventId: "ev1" };

async function setup({ port = true, token = TOKEN } = {}) {
  const google = fakeGoogleApi();
  google.putEvent({ id: "ev1", attendees: [{ email: "carol@example.com", responseStatus: "accepted" }] });
  const filed: ApprovalRequest[] = [];
  const retired = new AbortController();
  const tokens = { current: token, asked: 0 };
  const rules: ConnectionRulesResponse = { connections: [{ id: ID, service: "google", allow: [] }], blocks: [] };
  const hooks: { before?: (method: string) => void } = {};
  const service = googleService({
    connectionId: ID,
    accessToken: async () => {
      tokens.asked++;
      return tokens.current;
    },
    requester: async (request) => {
      hooks.before?.(request.method);
      return google.requester(request);
    },
    retired: retired.signal,
    rules: async () => structuredClone(rules),
    ...(port && { approvals: { file: async (request) => ({ id: `ask-${filed.push(structuredClone(request))}` }) } }),
  });
  const { tools } = await service.listTools();
  rules.connections[0]!.allow = tools.map((t) => ({ tool: t.name, hash: t.hash }));

  async function ask(args: Record<string, unknown>, name = "invite_people") {
    const hash = tools.find((t) => t.name === name)!.hash;
    const outcome = await service.callTool(name, args, { rule: { allow: true, definitionHash: hash }, blocked: [], currentHash: hash });
    return outcome.status === "done" ? { status: outcome.status, said: outcome.text } : { status: outcome.status, said: outcome.error.message };
  }
  async function run(request: ApprovalRequest, signal = new AbortController().signal) {
    const outcome = await service.runApproved(request, signal);
    return outcome.status === "done" ? { status: outcome.status, said: outcome.text } : { status: outcome.status, said: outcome.error.message };
  }
  return { google, filed, retired, rules, tokens, hooks, ask, run };
}

async function asked(args: Record<string, unknown>, options?: Parameters<typeof setup>[0]) {
  const s = await setup(options);
  await s.ask(args);
  const request = s.filed[0]!;
  s.google.requests.length = 0;
  return { ...s, request };
}

describe("a pack block on Gmail's address", () => {
  it("stops an approved Gmail call before any request", async () => {
    const s = await setup();
    s.rules.blocks = [{ service: "https://gmail.googleapis.com" }];
    const request = { connectionId: ID, tool: "create_draft", args: { to: ["bob@example.com"], subject: "s", body: "b" }, emailGuests: false };
    expect(await s.run(request as ApprovalRequest)).toEqual({ status: "not_sent", said: "the rules do not allow this call" });
    expect(s.google.requests).toEqual([]);
  });
});

describe("asking to invite people", () => {
  it("files one request for an event with guests, sends no write and shows every guest", async () => {
    const s = await setup();
    const guests = Array.from({ length: 50 }, (_, i) => `guest${i}@example.com`);
    expect((await s.ask({ ...fresh, guests })).said).toContain("Waiting for the owner's OK");
    expect(s.filed).toHaveLength(1);
    for (const guest of guests) expect(s.filed[0]!.summary).toContain(guest);
    expect(s.google.writes()).toEqual([]);
  });

  it("refuses when it cannot show every guest", async () => {
    const s = await setup();
    s.google.putEvent({ id: "big", attendees: Array.from({ length: 1000 }, (_, i) => ({ email: `guest${i}@example.com` })) });
    expect((await s.ask({ eventId: "big", guests: ["bob@example.com"] })).said).toContain("too large to show the owner in full");
    expect(s.filed).toEqual([]);
    expect(s.google.writes()).toEqual([]);
  });

  it("files no request for a call that is refused", async () => {
    const s = await setup();
    await s.ask({ guests: ["not an address"], title: "t", ...times });
    await s.ask({ eventId: "missing", guests: ["bob@example.com"] });
    expect(s.filed).toEqual([]);
    expect(s.google.writes()).toEqual([]);
  });

  it("asks even where the rule says allow, and refuses when nothing can ask", async () => {
    const s = await setup({ port: false });
    for (const args of [fresh, existing]) {
      expect(await s.ask(args)).toEqual({ status: "not_sent", said: "This needs the owner's OK, and asking first isn't available yet. Nothing was sent." });
    }
    expect(s.google.writes()).toEqual([]);
  });
});

describe("running an approved invitation", () => {
  it("writes a new event once, emailing the guests, with exactly the approved values and a token got then", async () => {
    const s = await asked(fresh, { token: TOKEN });
    s.tokens.asked = 0;
    expect((await s.run(s.request)).status).toBe("done");
    expect(s.tokens.asked).toBe(1);
    const writes = s.google.writes();
    expect(writes.map((w) => `${w.method} ${w.url.search}`)).toEqual(["POST ?sendUpdates=all"]);
    expect(writes[0]!.body).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      summary: "Kickoff",
      start: { dateTime: times.start },
      end: { dateTime: times.end },
      attendees: [{ email: "alice@example.com" }, { email: "bob@example.com" }],
    });
  });

  it("adds guests to an existing event once, keeping the ones on it", async () => {
    const s = await asked(existing);
    expect((await s.run(s.request)).status).toBe("done");
    const writes = s.google.writes();
    expect(writes.map((w) => `${w.method} ${w.url.search}`)).toEqual(["PATCH ?sendUpdates=all"]);
    expect(writes[0]!.body).toEqual({ attendees: [{ email: "carol@example.com", responseStatus: "accepted" }, { email: "bob@example.com" }] });
  });

  it("writes nothing when the event changed after asking, and says so", async () => {
    const s = await asked(existing);
    s.google.putEvent({ id: "ev1", summary: "Another time" });
    expect(await s.run(s.request)).toEqual({ status: "not_sent", said: "the event changed, so nothing was done" });
    expect(s.google.writes()).toEqual([]);
  });

  it.each([
    ["a new event", fresh],
    ["an existing event", existing],
  ])("writes nothing to %s once the connection is retired", async (_what, args) => {
    const s = await asked(args);
    s.retired.abort();
    expect(await s.run(s.request)).toMatchObject({ status: "not_sent", said: expect.stringContaining("disconnected or its sign-in replaced") });
    expect(s.google.requests).toEqual([]);
  });

  it("writes nothing when the connection is retired between reading the event and writing it", async () => {
    const s = await asked(existing);
    s.hooks.before = () => s.retired.abort();
    expect((await s.run(s.request)).status).toBe("not_sent");
    expect(s.google.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it.each([
    ["switched off", (r: ConnectionRulesResponse) => void (r.connections[0]!.allow = [])],
    ["blocked", (r: ConnectionRulesResponse) => void r.blocks.push({ service: "google", tool: "invite_people" })],
    ["on a blocked address", (r: ConnectionRulesResponse) => void r.blocks.push({ service: "https://www.googleapis.com" })],
    ["gone from the hub's rules", (r: ConnectionRulesResponse) => void (r.connections = [])],
    ["changed", (r: ConnectionRulesResponse) => void (r.connections[0]!.allow = r.connections[0]!.allow.map((a) => ({ ...a, hash: "0".repeat(64) })))],
  ])("sends nothing when the tool was %s after asking", async (_what, change) => {
    const s = await asked(fresh);
    change(s.rules);
    expect((await s.run(s.request)).status).toBe("not_sent");
    expect(s.google.requests).toEqual([]);
  });

  it.each([
    ["another event", (r: ApprovalRequest) => ({ ...r, args: { ...existing, eventId: "ev2" } })],
    ["a new event", (r: ApprovalRequest) => ({ ...r, args: fresh })],
    ["another tool", (r: ApprovalRequest) => ({ ...r, tool: "delete_event", args: { eventId: "ev1" } })],
    ["the same guests under another tool", (r: ApprovalRequest) => ({ ...r, tool: "add_event" })],
    ["another connection", (r: ApprovalRequest) => ({ ...r, connectionId: "cn-other" })],
  ])("cannot be used for %s", async (_what, change) => {
    const s = await asked(existing);
    s.google.putEvent({ id: "ev2" });
    expect((await s.run(change(s.request))).status).toBe("not_sent");
    expect(s.google.writes()).toEqual([]);
  });

  it.each([
    ["a new event", fresh],
    ["an existing event", existing],
  ])("says the outcome is unknown when the answer for %s is lost, and does not write again", async (_what, args) => {
    const s = await asked(args);
    s.google.loseWrite = true;
    expect((await s.run(s.request)).status).toBe("unknown");
    expect(s.google.writes()).toHaveLength(1);
  });

  it("does not try again after Google refuses the access token", async () => {
    const s = await asked(fresh);
    s.tokens.current = "an-old-access-token";
    expect((await s.run(s.request)).status).toBe("not_sent");
    expect(s.google.requests).toHaveLength(1);
  });
});
